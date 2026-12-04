import { forwardRef, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  Disc3,
  ExternalLink,
  HardDrive,
  Headphones,
  ListMusic,
  Pause,
  Play,
  Radio,
  SkipBack,
  SkipForward,
  Star,
} from 'lucide-react';
import { AudioSource, Show } from '../types';
import {
  formatLocation,
  formatReadableDate,
  formatShowFullTitle,
  getBaseVenueName,
  getOrderedSongTitles,
  getShowPosterUrl,
} from '../utils/shows';
import { formatDurationCompact, formatTimestamp } from '../utils/chapters';
import { VideoInfo } from '../utils/video';

export interface PlayerViewportHandle {
  seekTo: (seconds: number) => void;
  seekRelative: (deltaSeconds: number) => void;
  togglePlay: () => void;
  setPlaybackRate: (rate: number) => void;
  requestFullscreen: () => void;
  selectAudioTrack: (trackIndex: number) => void;
}

export type DrivePlaybackMode = 'stream' | 'preview';

interface PlayerViewportProps {
  show: Show;
  videoInfo: VideoInfo | null;
  useNoCookie: boolean;
  driveMode: DrivePlaybackMode;
  audioSources: AudioSource[];
  loadingAudio: boolean;
  nugsReleaseUrl: string | null;
  nugsShowId: string | null;
  onDriveModeChange: (mode: DrivePlaybackMode) => void;
  onTimeUpdate: (currentTime: number, duration: number) => void;
  onPlayStateChange: (isPlaying: boolean) => void;
  onEnded: () => void;
}

interface YTPlayerInstance {
  seekTo: (seconds: number, allowSeekAhead?: boolean) => void;
  playVideo: () => void;
  pauseVideo: () => void;
  setPlaybackRate?: (rate: number) => void;
  getCurrentTime: () => number;
  getDuration: () => number;
  getPlayerState: () => number;
  destroy: () => void;
}

declare global {
  interface Window {
    YT?: {
      Player: new (
        element: HTMLElement | string,
        options: {
          videoId: string;
          host?: string;
          playerVars?: Record<string, string | number>;
          events?: {
            onReady?: (event: { target: YTPlayerInstance }) => void;
            onStateChange?: (event: { data: number; target: YTPlayerInstance }) => void;
          };
        }
      ) => YTPlayerInstance;
      PlayerState?: {
        ENDED: number;
        PLAYING: number;
        PAUSED: number;
      };
    };
    onYouTubeIframeAPIReady?: () => void;
  }
}

let ytApiPromise: Promise<void> | null = null;

function loadYouTubeIframeAPI(): Promise<void> {
  if (typeof window === 'undefined') return Promise.resolve();
  if (window.YT && typeof window.YT.Player === 'function') {
    return Promise.resolve();
  }
  if (ytApiPromise) return ytApiPromise;

  ytApiPromise = new Promise<void>((resolve) => {
    const prevCallback = window.onYouTubeIframeAPIReady;
    window.onYouTubeIframeAPIReady = () => {
      if (prevCallback) prevCallback();
      resolve();
    };

    const existing = document.querySelector('script[src*="youtube.com/iframe_api"]');
    if (!existing) {
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => resolve();
      document.head.appendChild(script);
    }

    window.setTimeout(() => resolve(), 3500);
  });

  return ytApiPromise;
}

export const PlayerViewport = forwardRef<PlayerViewportHandle, PlayerViewportProps>(
  function PlayerViewport(
    {
      show,
      videoInfo,
      useNoCookie,
      driveMode,
      audioSources,
      loadingAudio,
      nugsReleaseUrl,
      nugsShowId,
      onDriveModeChange,
      onTimeUpdate,
      onPlayStateChange,
      onEnded,
    },
    ref
  ) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const ytHostRef = useRef<HTMLDivElement | null>(null);
    const ytPlayerRef = useRef<YTPlayerInstance | null>(null);
    const mediaRef = useRef<HTMLVideoElement | null>(null);
    const audioRef = useRef<HTMLAudioElement | null>(null);

    const [ytFallbackIframe, setYtFallbackIframe] = useState(false);
    const [streamError, setStreamError] = useState<string | null>(null);
    const [driveStarted, setDriveStarted] = useState(false);
    const [driveFallbackNotice, setDriveFallbackNotice] = useState<string | null>(null);
    const [posterImgFailed, setPosterImgFailed] = useState(false);

    // Relisten / Archive.org audio streamer state (for audio-only shows)
    const [selectedSourceIdx, setSelectedSourceIdx] = useState(0);
    const [selectedTrackIdx, setSelectedTrackIdx] = useState(0);
    const [audioPlaying, setAudioPlaying] = useState(false);
    const [audioTrackTime, setAudioTrackTime] = useState(0);
    const [audioTrackDur, setAudioTrackDur] = useState(0);

    const onTimeUpdateRef = useRef(onTimeUpdate);
    const onPlayStateRef = useRef(onPlayStateChange);
    const onEndedRef = useRef(onEnded);
    onTimeUpdateRef.current = onTimeUpdate;
    onPlayStateRef.current = onPlayStateChange;
    onEndedRef.current = onEnded;

    const location = formatLocation(show);
    const displayVenue = getBaseVenueName(show.venue);
    const songCount = getOrderedSongTitles(show).length;
    const posterUrl = !posterImgFailed ? getShowPosterUrl(show) : null;

    const activeAudioSource = audioSources[selectedSourceIdx] ?? audioSources[0] ?? null;
    const audioTracks = useMemo(
      () => activeAudioSource?.tracks ?? [],
      [activeAudioSource]
    );
    const activeAudioTrack = audioTracks[selectedTrackIdx] ?? audioTracks[0] ?? null;

    // Cumulative start offsets for Relisten audio tracks so global chapter timeline stays in sync
    const audioCumulativeStarts = useMemo(() => {
      const starts: number[] = [];
      let acc = 0;
      for (const t of audioTracks) {
        starts.push(acc);
        acc += t.durationSeconds || 0;
      }
      return { starts, total: acc };
    }, [audioTracks]);

    useEffect(() => {
      setDriveStarted(false);
      setDriveFallbackNotice(null);
      setPosterImgFailed(false);
      setSelectedSourceIdx(0);
      setSelectedTrackIdx(0);
      setAudioPlaying(false);
      setAudioTrackTime(0);
      setAudioTrackDur(0);
    }, [show.id, videoInfo?.embedUrl]);

    // Mount YouTube IFrame Player API when source === 'youtube'
    useEffect(() => {
      setStreamError(null);
      setYtFallbackIframe(false);

      if (!videoInfo || videoInfo.source !== 'youtube') {
        if (ytPlayerRef.current) {
          try {
            ytPlayerRef.current.destroy();
          } catch {
            // Ignore
          }
          ytPlayerRef.current = null;
        }
        return;
      }

      let cancelled = false;
      let pollId: number | null = null;

      loadYouTubeIframeAPI().then(() => {
        if (cancelled || !ytHostRef.current) return;
        if (!window.YT || typeof window.YT.Player !== 'function') {
          setYtFallbackIframe(true);
          return;
        }

        ytHostRef.current.innerHTML = '';
        const mountEl = document.createElement('div');
        mountEl.className = 'w-full h-full';
        ytHostRef.current.appendChild(mountEl);

        try {
          const player = new window.YT.Player(mountEl, {
            videoId: videoInfo.id,
            host: useNoCookie ? 'https://www.youtube-nocookie.com' : 'https://www.youtube.com',
            playerVars: {
              rel: 0,
              playsinline: 1,
              modestbranding: 1,
              enablejsapi: 1,
              origin: window.location.origin,
            },
            events: {
              onReady: (event) => {
                if (cancelled) return;
                const dur = event.target.getDuration?.() ?? 0;
                const cur = event.target.getCurrentTime?.() ?? 0;
                onTimeUpdateRef.current(cur, dur);
              },
              onStateChange: (event) => {
                if (cancelled) return;
                const playing = event.data === 1;
                onPlayStateRef.current(playing);
                if (event.data === 0) {
                  onEndedRef.current();
                }
              },
            },
          });

          ytPlayerRef.current = player;

          pollId = window.setInterval(() => {
            if (!ytPlayerRef.current) return;
            try {
              const cur = ytPlayerRef.current.getCurrentTime?.();
              const dur = ytPlayerRef.current.getDuration?.();
              if (typeof cur === 'number' && Number.isFinite(cur)) {
                onTimeUpdateRef.current(
                  cur,
                  typeof dur === 'number' && Number.isFinite(dur) ? dur : 0
                );
              }
            } catch {
              // Ignore polling errors while iframe initializes
            }
          }, 500);
        } catch {
          setYtFallbackIframe(true);
        }
      });

      return () => {
        cancelled = true;
        if (pollId !== null) window.clearInterval(pollId);
        if (ytPlayerRef.current) {
          try {
            ytPlayerRef.current.destroy();
          } catch {
            // Ignore
          }
          ytPlayerRef.current = null;
        }
      };
    }, [videoInfo?.source, videoInfo?.id, useNoCookie]);

    // Mount HLS (.m3u8) or direct HTML5 video/audio stream OR Drive /api/stream native HTML5 video
    useEffect(() => {
      setStreamError(null);
      const isDriveNative =
        videoInfo?.source === 'drive' && driveMode === 'stream' && driveStarted;
      const isDirect =
        videoInfo?.source === 'hls' ||
        videoInfo?.source === 'direct-video' ||
        videoInfo?.source === 'direct-audio';

      if (!isDriveNative && !isDirect) {
        return;
      }

      const mediaEl = mediaRef.current;
      if (!mediaEl || !videoInfo) return;

      let hls: Hls | null = null;

      if (videoInfo.source === 'hls') {
        if (Hls.isSupported()) {
          hls = new Hls({ enableWorker: true });
          hls.loadSource(videoInfo.embedUrl);
          hls.attachMedia(mediaEl);
          hls.on(Hls.Events.ERROR, (_evt, data) => {
            if (data.fatal) {
              setStreamError(
                'Direct HLS stream could not be loaded. Paste a fresh stream URL in Nugs & Stream.'
              );
            }
          });
        } else if (mediaEl.canPlayType('application/vnd.apple.mpegurl')) {
          mediaEl.src = videoInfo.embedUrl;
        } else {
          setStreamError('HLS playback is not supported in this browser.');
        }
      } else if (isDriveNative && videoInfo.streamProxyUrl) {
        mediaEl.src = videoInfo.streamProxyUrl;
        mediaEl.play().catch(() => {});
      } else {
        mediaEl.src = videoInfo.embedUrl;
      }

      return () => {
        if (hls) {
          hls.destroy();
        }
        mediaEl.pause();
        mediaEl.removeAttribute('src');
        mediaEl.load();
      };
    }, [videoInfo?.source, videoInfo?.embedUrl, videoInfo?.streamProxyUrl, driveMode, driveStarted]);

    const jumpAudioTrack = (trackIndex: number, offsetWithinTrack = 0, autoPlay = true) => {
      if (trackIndex < 0 || trackIndex >= audioTracks.length) return;
      setSelectedTrackIdx(trackIndex);
      const track = audioTracks[trackIndex];
      const streamUrl = track?.mp3Url || track?.flacUrl;
      const el = audioRef.current;
      if (el && streamUrl) {
        if (el.src !== streamUrl) {
          el.src = streamUrl;
        }
        el.currentTime = Math.max(0, offsetWithinTrack);
        if (autoPlay) {
          el.play().catch(() => {});
        }
      }
      const globalTime = (audioCumulativeStarts.starts[trackIndex] ?? 0) + offsetWithinTrack;
      onTimeUpdateRef.current(globalTime, audioCumulativeStarts.total);
    };

    useImperativeHandle(
      ref,
      () => ({
        seekTo: (seconds: number) => {
          const safe = Math.max(0, seconds);
          if (videoInfo?.source === 'youtube' && ytPlayerRef.current) {
            try {
              ytPlayerRef.current.seekTo(safe, true);
              ytPlayerRef.current.playVideo();
              onTimeUpdateRef.current(safe, ytPlayerRef.current.getDuration?.() ?? 0);
            } catch {
              // Ignore
            }
          } else if (
            videoInfo?.source === 'drive' &&
            driveMode === 'stream' &&
            mediaRef.current
          ) {
            if (!driveStarted) setDriveStarted(true);
            mediaRef.current.currentTime = safe;
            mediaRef.current.play().catch(() => {});
            onTimeUpdateRef.current(safe, mediaRef.current.duration || 0);
          } else if (
            (videoInfo?.source === 'hls' ||
              videoInfo?.source === 'direct-video' ||
              videoInfo?.source === 'direct-audio') &&
            mediaRef.current
          ) {
            mediaRef.current.currentTime = safe;
            mediaRef.current.play().catch(() => {});
            onTimeUpdateRef.current(safe, mediaRef.current.duration || 0);
          } else if (!videoInfo && audioTracks.length > 0) {
            // Map global show timestamp to the corresponding Relisten audio track
            let targetIdx = 0;
            for (let i = audioCumulativeStarts.starts.length - 1; i >= 0; i -= 1) {
              if (safe >= audioCumulativeStarts.starts[i]) {
                targetIdx = i;
                break;
              }
            }
            const within = Math.max(0, safe - (audioCumulativeStarts.starts[targetIdx] ?? 0));
            jumpAudioTrack(targetIdx, within, true);
          } else if (videoInfo?.source === 'drive') {
            setDriveStarted(true);
          }
        },
        seekRelative: (deltaSeconds: number) => {
          if (videoInfo?.source === 'youtube' && ytPlayerRef.current) {
            try {
              const cur = ytPlayerRef.current.getCurrentTime?.() ?? 0;
              const target = Math.max(0, cur + deltaSeconds);
              ytPlayerRef.current.seekTo(target, true);
              onTimeUpdateRef.current(target, ytPlayerRef.current.getDuration?.() ?? 0);
            } catch {
              // Ignore
            }
          } else if (mediaRef.current) {
            const target = Math.max(0, (mediaRef.current.currentTime || 0) + deltaSeconds);
            mediaRef.current.currentTime = target;
            onTimeUpdateRef.current(target, mediaRef.current.duration || 0);
          } else if (audioRef.current) {
            const target = Math.max(0, (audioRef.current.currentTime || 0) + deltaSeconds);
            audioRef.current.currentTime = target;
            const globalTime =
              (audioCumulativeStarts.starts[selectedTrackIdx] ?? 0) + target;
            onTimeUpdateRef.current(globalTime, audioCumulativeStarts.total);
          }
        },
        togglePlay: () => {
          if (videoInfo?.source === 'youtube' && ytPlayerRef.current) {
            try {
              const state = ytPlayerRef.current.getPlayerState?.();
              if (state === 1) ytPlayerRef.current.pauseVideo();
              else ytPlayerRef.current.playVideo();
            } catch {
              // Ignore
            }
          } else if (mediaRef.current) {
            if (mediaRef.current.paused) mediaRef.current.play().catch(() => {});
            else mediaRef.current.pause();
          } else if (audioRef.current && activeAudioTrack) {
            const streamUrl = activeAudioTrack.mp3Url || activeAudioTrack.flacUrl;
            if (streamUrl && audioRef.current.src !== streamUrl) {
              audioRef.current.src = streamUrl;
            }
            if (audioRef.current.paused) audioRef.current.play().catch(() => {});
            else audioRef.current.pause();
          } else if (videoInfo?.source === 'drive') {
            setDriveStarted(true);
          }
        },
        setPlaybackRate: (rate: number) => {
          if (videoInfo?.source === 'youtube' && ytPlayerRef.current?.setPlaybackRate) {
            try {
              ytPlayerRef.current.setPlaybackRate(rate);
            } catch {
              // Ignore
            }
          }
          if (mediaRef.current) {
            mediaRef.current.playbackRate = rate;
          }
          if (audioRef.current) {
            audioRef.current.playbackRate = rate;
          }
        },
        requestFullscreen: () => {
          const target = mediaRef.current ?? containerRef.current;
          if (!target) return;
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          } else if (typeof target.requestFullscreen === 'function') {
            target.requestFullscreen().catch(() => {});
          }
        },
        selectAudioTrack: (trackIndex: number) => {
          jumpAudioTrack(trackIndex, 0, true);
        },
      }),
      [
        videoInfo?.source,
        driveMode,
        driveStarted,
        audioTracks,
        audioCumulativeStarts,
        selectedTrackIdx,
        activeAudioTrack,
      ]
    );

    const isDirectMedia =
      videoInfo?.source === 'hls' ||
      videoInfo?.source === 'direct-video' ||
      videoInfo?.source === 'direct-audio';

    return (
      <div
        ref={containerRef}
        className="aspect-video w-full bg-black md:rounded-t-xl overflow-hidden border-b border-white/[0.08] shadow-2xl relative"
      >
        {/* AUDIO-ONLY SHOWS: Official Poster + Live Relisten / Archive.org Audio Streamer */}
        {!videoInfo ? (
          <div
            data-testid="audio-only-stage"
            className="w-full h-full relative bg-[#0c0c10] flex flex-col justify-between overflow-hidden"
          >
            {/* Atmospheric Backdrop */}
            {posterUrl ? (
              <>
                <img
                  src={posterUrl}
                  alt=""
                  aria-hidden="true"
                  referrerPolicy="no-referrer"
                  onError={() => setPosterImgFailed(true)}
                  className="absolute inset-0 w-full h-full object-cover object-center opacity-25 blur-xl scale-110 pointer-events-none"
                />
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-gradient-to-t from-[#09090b] via-[#09090b]/75 to-[#09090b]/60 pointer-events-none"
                />
              </>
            ) : (
              <div
                aria-hidden="true"
                className="absolute inset-0 bg-gradient-to-br from-[#231914] via-[#121217] to-[#09090c] pointer-events-none"
              />
            )}

            <audio
              ref={audioRef}
              preload="metadata"
              onTimeUpdate={(e) => {
                const t = e.currentTarget.currentTime || 0;
                const d = Number.isFinite(e.currentTarget.duration)
                  ? e.currentTarget.duration
                  : activeAudioTrack?.durationSeconds || 0;
                setAudioTrackTime(t);
                setAudioTrackDur(d);
                const globalTime =
                  (audioCumulativeStarts.starts[selectedTrackIdx] ?? 0) + t;
                onTimeUpdateRef.current(globalTime, audioCumulativeStarts.total || d);
              }}
              onPlay={() => {
                setAudioPlaying(true);
                onPlayStateRef.current(true);
              }}
              onPause={() => {
                setAudioPlaying(false);
                onPlayStateRef.current(false);
              }}
              onEnded={() => {
                if (selectedTrackIdx < audioTracks.length - 1) {
                  jumpAudioTrack(selectedTrackIdx + 1, 0, true);
                } else {
                  setAudioPlaying(false);
                  onPlayStateRef.current(false);
                  onEndedRef.current();
                }
              }}
            />

            <div className="relative z-10 flex-1 flex flex-col md:flex-row items-center justify-center gap-5 md:gap-8 px-5 md:px-10 py-5 min-h-0">
              {/* Show Poster / Vinyl Sleeve */}
              <div className="w-28 h-28 sm:w-36 sm:h-36 md:w-44 md:h-44 rounded-xl overflow-hidden border border-white/15 bg-[#15151b] shadow-2xl shrink-0 flex items-center justify-center">
                {posterUrl ? (
                  <img
                    src={posterUrl}
                    alt={`${displayVenue} concert poster`}
                    referrerPolicy="no-referrer"
                    onError={() => setPosterImgFailed(true)}
                    className="w-full h-full object-cover"
                  />
                ) : (
                  <div className="flex flex-col items-center text-center p-3">
                    <Disc3 className="w-10 h-10 text-amber-400/85 mb-2" aria-hidden="true" />
                    <span className="font-mono text-[11px] text-amber-300 tabular-nums">
                      {show.date}
                    </span>
                  </div>
                )}
              </div>

              {/* Right Details & Live Audio Controls */}
              <div className="min-w-0 flex-1 text-center md:text-left max-w-xl">
                <div className="inline-flex items-center gap-2 text-xs font-mono text-amber-300 mb-1">
                  <Headphones className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>
                    {activeAudioSource
                      ? `Archive Audio · ${activeAudioSource.isSoundboard ? 'Soundboard' : 'Audience Tape'}`
                      : 'Audio & Setlist Archive'}
                  </span>
                </div>

                <h2 className="font-serif text-xl sm:text-2xl md:text-3xl font-semibold text-[#faf8f3] truncate">
                  {displayVenue}
                </h2>
                <p className="text-xs sm:text-sm text-zinc-400 mt-0.5">
                  {formatReadableDate(show.date)}
                  {location ? ` · ${location}` : ''}
                </p>

                {loadingAudio ? (
                  <p className="text-xs text-zinc-400 mt-3 animate-pulse">
                    Checking Relisten &amp; Internet Archive for streamable taper audio...
                  </p>
                ) : activeAudioSource && audioTracks.length > 0 ? (
                  <div className="mt-3 space-y-2.5">
                    {/* Source Selector (if multiple tapers) + Rig info */}
                    <div className="flex flex-wrap items-center justify-center md:justify-start gap-2">
                      {audioSources.length > 1 ? (
                        <select
                          aria-label="Select taper audio source"
                          value={selectedSourceIdx}
                          onChange={(e) => {
                            const nextIdx = Number(e.target.value);
                            setSelectedSourceIdx(nextIdx);
                            setSelectedTrackIdx(0);
                            if (audioRef.current) {
                              audioRef.current.pause();
                              audioRef.current.removeAttribute('src');
                            }
                            setAudioPlaying(false);
                          }}
                          className="h-8 bg-[#16161d] border border-white/15 rounded-lg px-2.5 text-xs text-zinc-200 focus:outline-none focus:border-amber-400"
                        >
                          {audioSources.map((src, i) => (
                            <option key={src.id} value={i}>
                              {src.label}
                              {src.avgRating ? ` (★ ${src.avgRating})` : ''}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-white/[0.08] text-xs text-zinc-200">
                          <span>{activeAudioSource.label}</span>
                          {activeAudioSource.avgRating ? (
                            <span className="inline-flex items-center gap-0.5 text-amber-300 font-mono">
                              <Star className="w-3 h-3 fill-amber-300" aria-hidden="true" />
                              {activeAudioSource.avgRating}
                            </span>
                          ) : null}
                        </span>
                      )}

                      {activeAudioSource.externalUrl && (
                        <a
                          href={activeAudioSource.externalUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 text-xs text-zinc-400 hover:text-amber-300 transition-colors"
                        >
                          <ExternalLink className="w-3 h-3" aria-hidden="true" />
                          <span>Archive.org</span>
                        </a>
                      )}
                    </div>

                    {activeAudioSource.sourceRig && (
                      <p className="text-[11px] text-zinc-400 line-clamp-1">
                        Rig: {activeAudioSource.sourceRig}
                      </p>
                    )}

                    {/* Inline Taper Transport Bar */}
                    <div className="flex items-center justify-center md:justify-start gap-2 pt-1">
                      <button
                        type="button"
                        disabled={selectedTrackIdx <= 0}
                        onClick={() => jumpAudioTrack(selectedTrackIdx - 1, 0, true)}
                        aria-label="Previous audio track"
                        className="w-9 h-9 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] disabled:opacity-30 flex items-center justify-center text-zinc-200 cursor-pointer"
                      >
                        <SkipBack className="w-4 h-4" aria-hidden="true" />
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          const el = audioRef.current;
                          if (!el || !activeAudioTrack) return;
                          const url = activeAudioTrack.mp3Url || activeAudioTrack.flacUrl;
                          if (!url) return;
                          if (el.src !== url) el.src = url;
                          if (el.paused) el.play().catch(() => {});
                          else el.pause();
                        }}
                        aria-label={audioPlaying ? 'Pause archive audio' : 'Play archive audio'}
                        className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors cursor-pointer"
                      >
                        {audioPlaying ? (
                          <>
                            <Pause className="w-4 h-4 fill-zinc-950" aria-hidden="true" />
                            <span>Pause</span>
                          </>
                        ) : (
                          <>
                            <Play className="w-4 h-4 fill-zinc-950" aria-hidden="true" />
                            <span>Stream Tape</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        disabled={selectedTrackIdx >= audioTracks.length - 1}
                        onClick={() => jumpAudioTrack(selectedTrackIdx + 1, 0, true)}
                        aria-label="Next audio track"
                        className="w-9 h-9 rounded-lg bg-white/[0.08] hover:bg-white/[0.15] disabled:opacity-30 flex items-center justify-center text-zinc-200 cursor-pointer"
                      >
                        <SkipForward className="w-4 h-4" aria-hidden="true" />
                      </button>

                      {activeAudioTrack && (
                        <div className="min-w-0 text-left ml-1 hidden sm:block">
                          <p className="text-xs font-medium text-zinc-100 truncate max-w-[240px]">
                            {String(selectedTrackIdx + 1).padStart(2, '0')}. {activeAudioTrack.title}
                          </p>
                          <p className="text-[11px] font-mono tabular-nums text-zinc-400">
                            {formatTimestamp(audioTrackTime)} /{' '}
                            {formatDurationCompact(audioTrackDur || activeAudioTrack.durationSeconds)}
                          </p>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="mt-3 flex flex-wrap items-center justify-center md:justify-start gap-2.5">
                    {nugsReleaseUrl && nugsShowId ? (
                      <a
                        href={nugsReleaseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-2 h-9 px-4 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors"
                      >
                        <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>Listen on Nugs #{nugsShowId}</span>
                      </a>
                    ) : (
                      <span className="text-xs text-zinc-400">
                        No video or public taper audio archived for this date yet.
                      </span>
                    )}
                  </div>
                )}
              </div>
            </div>

            {/* Compact Taper Track Strip at Bottom when Relisten tracks exist */}
            {audioTracks.length > 0 && (
              <div className="relative z-10 px-4 py-2 bg-black/50 border-t border-white/[0.08] flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                <span className="text-[11px] text-zinc-500 font-mono shrink-0 mr-1">
                  {audioTracks.length} tracks:
                </span>
                {audioTracks.map((t, idx) => (
                  <button
                    key={`${t.position}-${t.title}`}
                    type="button"
                    onClick={() => jumpAudioTrack(idx, 0, true)}
                    className={`px-2.5 py-1 rounded text-[11px] whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                      idx === selectedTrackIdx
                        ? 'bg-amber-400 text-zinc-950 font-semibold'
                        : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.14]'
                    }`}
                  >
                    {String(idx + 1).padStart(2, '0')} {t.title}
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : videoInfo.source === 'youtube' ? (
          ytFallbackIframe ? (
            <iframe
              key={`${show.id}-${videoInfo.embedUrl}`}
              src={videoInfo.embedUrl}
              className="w-full h-full border-0"
              allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
              allowFullScreen
              referrerPolicy="strict-origin-when-cross-origin"
              title={formatShowFullTitle(show)}
            />
          ) : (
            <div
              ref={ytHostRef}
              className="w-full h-full [&>iframe]:w-full [&>iframe]:h-full"
              aria-label={formatShowFullTitle(show)}
            />
          )
        ) : videoInfo.source === 'drive' ? (
          <div className="w-full h-full relative bg-[#0b0b0e]">
            {driveStarted ? (
              driveMode === 'stream' && videoInfo.streamProxyUrl ? (
                <div className="w-full h-full relative bg-black">
                  <video
                    ref={mediaRef}
                    controls
                    playsInline
                    onTimeUpdate={(e) =>
                      onTimeUpdateRef.current(
                        e.currentTarget.currentTime || 0,
                        Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0
                      )
                    }
                    onPlay={() => onPlayStateRef.current(true)}
                    onPause={() => onPlayStateRef.current(false)}
                    onEnded={() => onEndedRef.current()}
                    onError={() => {
                      // Automatic seamless fallback to Google Drive /preview iframe if Drive quota-limits Range proxy
                      setDriveFallbackNotice(
                        'Direct Range stream was limited by Google Drive — switched automatically to Drive Preview.'
                      );
                      onDriveModeChange('preview');
                    }}
                    className="w-full h-full object-contain bg-black"
                  />
                </div>
              ) : (
                <div className="w-full h-full relative">
                  <iframe
                    key={`${show.id}-${videoInfo.embedUrl}`}
                    src={videoInfo.embedUrl}
                    className="w-full h-full border-0 bg-black"
                    allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share; fullscreen"
                    allowFullScreen
                    referrerPolicy="strict-origin-when-cross-origin"
                    title={formatShowFullTitle(show)}
                  />
                  {driveFallbackNotice && (
                    <div className="absolute top-3 left-3 right-14 px-3 py-1.5 rounded-lg bg-black/80 border border-amber-400/35 text-[11px] text-amber-200 backdrop-blur-sm pointer-events-none">
                      {driveFallbackNotice}
                    </div>
                  )}
                </div>
              )
            ) : (
              /* Concert Cinema Pre-Roll Poster Curtain */
              <button
                type="button"
                onClick={() => setDriveStarted(true)}
                aria-label={`Play concert video for ${displayVenue} on ${show.date}`}
                className="group w-full h-full relative flex flex-col items-center justify-center text-center overflow-hidden cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-amber-400"
              >
                {posterUrl ? (
                  <>
                    <img
                      src={posterUrl}
                      alt=""
                      aria-hidden="true"
                      referrerPolicy="no-referrer"
                      onError={() => setPosterImgFailed(true)}
                      className="absolute inset-0 w-full h-full object-cover object-center scale-[1.03] group-hover:scale-[1.06] transition-transform duration-500 ease-out"
                    />
                    <div
                      aria-hidden="true"
                      className="absolute inset-0 bg-gradient-to-t from-[#09090b]/95 via-[#09090b]/55 to-[#09090b]/45"
                    />
                  </>
                ) : (
                  <div
                    aria-hidden="true"
                    className="absolute inset-0 bg-gradient-to-br from-[#291b14] via-[#131217] to-[#09090d]"
                    style={{
                      backgroundImage:
                        'radial-gradient(circle at 75% 20%, rgba(251,191,36,0.28), transparent 55%), linear-gradient(to right, rgba(255,255,255,0.03) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.03) 1px, transparent 1px)',
                      backgroundSize: '100% 100%, 32px 32px, 32px 32px',
                    }}
                  />
                )}

                <div className="relative z-10 flex flex-col items-center px-6 max-w-2xl">
                  <div className="w-16 h-16 md:w-20 md:h-20 rounded-full bg-amber-400 group-hover:bg-amber-300 group-hover:scale-105 text-zinc-950 flex items-center justify-center shadow-[0_12px_40px_rgba(0,0,0,0.65)] transition-all duration-200 mb-5">
                    <Play
                      className="w-7 h-7 md:w-8 md:h-8 fill-zinc-950 translate-x-0.5"
                      aria-hidden="true"
                    />
                  </div>

                  <p className="text-xs md:text-sm font-mono tabular-nums text-amber-300 tracking-wide mb-1.5">
                    {formatReadableDate(show.date)}
                    {location ? ` · ${location}` : ''}
                  </p>

                  <h2 className="font-serif text-2xl md:text-4xl font-semibold text-[#faf8f3] tracking-tight drop-shadow-md">
                    {displayVenue}
                  </h2>

                  <div className="mt-3 flex flex-wrap items-center justify-center gap-3 text-xs text-zinc-300">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-black/55 border border-white/15 backdrop-blur-sm">
                      <HardDrive className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                      <span>
                        {driveMode === 'stream' ? 'HTML5 Range Stream' : 'Drive Preview'}
                      </span>
                    </span>
                    {songCount > 0 && (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-black/55 border border-white/15 backdrop-blur-sm font-mono tabular-nums">
                        <ListMusic className="w-3.5 h-3.5 text-amber-300" aria-hidden="true" />
                        <span>{songCount} songs</span>
                      </span>
                    )}
                  </div>
                </div>
              </button>
            )}
          </div>
        ) : isDirectMedia ? (
          <div className="w-full h-full relative bg-[#0b0b0e] flex items-center justify-center">
            {videoInfo.source === 'direct-audio' && (
              <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none px-6 text-center">
                {posterUrl ? (
                  <img
                    src={posterUrl}
                    alt={`${displayVenue} artwork`}
                    referrerPolicy="no-referrer"
                    className="w-40 h-40 rounded-xl object-cover shadow-2xl border border-white/15 mb-4"
                  />
                ) : (
                  <Radio className="w-16 h-16 text-amber-400/80 mb-4" aria-hidden="true" />
                )}
                <p className="font-serif text-xl font-semibold text-[#f4f4f0]">{displayVenue}</p>
                <p className="text-xs font-mono tabular-nums text-zinc-400 mt-1">
                  {formatReadableDate(show.date)}
                  {location ? ` · ${location}` : ''}
                </p>
              </div>
            )}

            <video
              ref={mediaRef}
              controls
              playsInline
              onTimeUpdate={(e) =>
                onTimeUpdateRef.current(
                  e.currentTarget.currentTime || 0,
                  Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0
                )
              }
              onPlay={() => onPlayStateRef.current(true)}
              onPause={() => onPlayStateRef.current(false)}
              onEnded={() => onEndedRef.current()}
              className={`w-full h-full ${
                videoInfo.source === 'direct-audio' ? 'opacity-90' : 'object-contain bg-black'
              }`}
            />

            {streamError && (
              <div className="absolute inset-x-4 bottom-16 rounded-lg bg-zinc-950/95 border border-amber-400/40 px-4 py-3 text-xs text-amber-200">
                {streamError}
              </div>
            )}
          </div>
        ) : null}
      </div>
    );
  }
);
