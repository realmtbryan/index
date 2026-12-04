import { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Code2,
  Download,
  GitCommitHorizontal,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Wrench,
  X,
} from 'lucide-react';
import {
  SetlistSet,
  Show,
  ShowEventType,
  ShowOverride,
  StructuredSong,
} from '../types';
import { buildOverridesJsonExport } from '../utils/dataLoader';
import { parseDurationString } from '../utils/chapters';
import { getBaseVenueName, getStructuredSets, parseShowYear } from '../utils/shows';
import { GIT_BRANCH } from '../utils/env';

interface ArchiveStudioDrawerProps {
  open: boolean;
  editingShow: Show | null;
  stagedOverrides: Record<string, ShowOverride>;
  onClose: () => void;
  onStageOverride: (override: ShowOverride) => void;
  onRemoveStagedOverride: (showId: string) => void;
  onResetAllStaged: () => void;
}

type StudioTab = 'editor' | 'diff' | 'push';

/**
 * Serialize structured sets into a human-friendly multiline format for editing:
 * Set 1:
 * Dust In A Baggie > [04:12]
 * Turmoil & Tinfoil [12:45]
 * Encore:
 * Highway Hypnosis
 */
function serializeSetsForEditor(show: Show | null): string {
  if (!show) return '';
  const sets = getStructuredSets(show);
  if (sets.length === 0) return '';
  return sets
    .map((set) => {
      const header = `${set.name}:`;
      const lines = set.songs.map((s) => {
        let line = s.title;
        if (s.originalArtist) line += ` (${s.originalArtist})`;
        if (s.segue) line += ' >';
        if (typeof s.durationSeconds === 'number' && s.durationSeconds > 0) {
          const m = Math.floor(s.durationSeconds / 60);
          const sec = s.durationSeconds % 60;
          line += ` [${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}]`;
        }
        return line;
      });
      return `${header}\n${lines.join('\n')}`;
    })
    .join('\n\n');
}

/**
 * Parse multiline structured setlist text into SetlistSet[] + flat pipe setlist + trackDurations/trackSets.
 */
function parseEditorSetlist(raw: string): {
  sets: SetlistSet[];
  setlist: string;
  trackDurations: number[];
  trackSets: number[];
} {
  const lines = raw.split(/\r?\n/).map((l) => l.trim());
  const sets: SetlistSet[] = [];
  let currentSet: SetlistSet = { name: 'Set 1', setNumber: 1, songs: [] };
  let globalPos = 1;

  for (const line of lines) {
    if (!line) continue;
    const headerMatch = line.match(/^(Set\s*[123]|Encore\s*2?|Soundcheck)\s*:?$/i);
    if (headerMatch) {
      if (currentSet.songs.length > 0) sets.push(currentSet);
      const name = headerMatch[1].trim();
      const setNumber = /encore\s*2/i.test(name)
        ? 5
        : /encore/i.test(name)
        ? 4
        : /set\s*3/i.test(name)
        ? 3
        : /set\s*2/i.test(name)
        ? 2
        : 1;
      currentSet = { name, setNumber, songs: [] };
      continue;
    }

    let working = line;
    let durationSeconds: number | undefined;
    const durMatch = working.match(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]\s*$/);
    if (durMatch) {
      const secs = parseDurationString(durMatch[1]);
      if (secs !== null && secs > 0) durationSeconds = secs;
      working = working.slice(0, durMatch.index).trim();
    }

    const segue = working.endsWith('>') || working.endsWith('->');
    working = working.replace(/\s*-?>\s*$/, '').trim();

    let originalArtist: string | undefined;
    const coverMatch = working.match(/\(([^)]{2,60})\)\s*$/);
    if (coverMatch) {
      originalArtist = coverMatch[1].trim();
      working = working.slice(0, coverMatch.index).trim();
    }

    if (!working) continue;
    const song: StructuredSong = {
      position: globalPos++,
      title: working,
      segue: segue || undefined,
      originalArtist,
      durationSeconds,
    };
    currentSet.songs.push(song);
  }

  if (currentSet.songs.length > 0) sets.push(currentSet);

  const flatSongs = sets.flatMap((s) =>
    s.songs.map((song) => ({ song, setNumber: s.setNumber }))
  );
  const setlist = flatSongs.map((f) => f.song.title).join(' | ');
  const hasAnyDur = flatSongs.some((f) => typeof f.song.durationSeconds === 'number');
  const trackDurations = hasAnyDur
    ? flatSongs.map((f) => f.song.durationSeconds ?? 0)
    : [];
  const trackSets = flatSongs.map((f) => f.setNumber);

  return { sets, setlist, trackDurations, trackSets };
}

export function ArchiveStudioDrawer({
  open,
  editingShow,
  stagedOverrides,
  onClose,
  onStageOverride,
  onRemoveStagedOverride,
  onResetAllStaged,
}: ArchiveStudioDrawerProps) {
  const [tab, setTab] = useState<StudioTab>('editor');
  const [isNewMode, setIsNewMode] = useState(!editingShow);

  // Form fields
  const [showId, setShowId] = useState('');
  const [date, setDate] = useState('');
  const [venue, setVenue] = useState('');
  const [city, setCity] = useState('');
  const [stateCode, setStateCode] = useState('');
  const [country, setCountry] = useState('');
  const [tour, setTour] = useState('');
  const [eventType, setEventType] = useState<ShowEventType>('full_show');
  const [videoUrl, setVideoUrl] = useState('');
  const [extraPartsText, setExtraPartsText] = useState('');
  const [customPosterUrl, setCustomPosterUrl] = useState('');
  const [nugsReleaseId, setNugsReleaseId] = useState('');
  const [bmfsdbUuid, setBmfsdbUuid] = useState('');
  const [weather, setWeather] = useState('');
  const [moonPhase, setMoonPhase] = useState('');
  const [notes, setNotes] = useState('');
  const [setlistText, setSetlistText] = useState('');
  const [set1Offset, setSet1Offset] = useState('0');
  const [set2Offset, setSet2Offset] = useState('0');
  const [encoreOffset, setEncoreOffset] = useState('0');

  // Auto-fetch preview state
  const [fetchUrl, setFetchUrl] = useState('');
  const [fetchLoading, setFetchLoading] = useState(false);
  const [fetchStatus, setFetchStatus] = useState<string | null>(null);

  // Stage & GitHub push state (PAT & secret kept strictly in React memory — NEVER persisted to localStorage)
  const [stageMessage, setStageMessage] = useState<string | null>(null);
  const [githubBranch, setGithubBranch] = useState(
    GIT_BRANCH && GIT_BRANCH !== 'main' && GIT_BRANCH !== 'master' ? GIT_BRANCH : 'dev'
  );
  const [githubOwner, setGithubOwner] = useState('');
  const [githubRepo, setGithubRepo] = useState('');
  const [adminSecret, setAdminSecret] = useState('');
  const [githubPat, setGithubPat] = useState('');
  const [commitMessage, setCommitMessage] = useState('chore(archive-studio): update overrides.json');
  const [pushLoading, setPushLoading] = useState(false);
  const [pushResult, setPushResult] = useState<{ ok: boolean; text: string; url?: string } | null>(
    null
  );

  // Hydrate form when editingShow or modal opens
  useEffect(() => {
    if (!open) return;
    if (editingShow) {
      setIsNewMode(false);
      setShowId(editingShow.id);
      setDate(editingShow.date);
      setVenue(getBaseVenueName(editingShow.venue));
      setCity(editingShow.city || '');
      setStateCode(editingShow.state || '');
      setCountry(editingShow.country || '');
      setTour(editingShow.tour || '');
      setEventType(editingShow.eventType || 'full_show');
      setVideoUrl(editingShow.directStreamUrl || editingShow.videoUrl || '');
      setExtraPartsText('');
      setCustomPosterUrl(editingShow.customPosterUrl || editingShow.posterUrl || '');
      setNugsReleaseId(editingShow.nugsReleaseId || editingShow.nugsShowId || '');
      setBmfsdbUuid(editingShow.bmfsdbUuid || '');
      setWeather(editingShow.weather || '');
      setMoonPhase(editingShow.moonPhase || '');
      setNotes(editingShow.notes || '');
      setSetlistText(serializeSetsForEditor(editingShow));
      setSet1Offset(String(editingShow.timing?.setOffsetsSeconds?.set1 ?? 0));
      setSet2Offset(String(editingShow.timing?.setOffsetsSeconds?.set2 ?? 0));
      setEncoreOffset(String(editingShow.timing?.setOffsetsSeconds?.encore ?? 0));
    } else {
      resetToNewShow();
    }
    setStageMessage(null);
    setFetchStatus(null);
  }, [open, editingShow]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  const resetToNewShow = () => {
    setIsNewMode(true);
    setShowId('');
    setDate(new Date().toISOString().slice(0, 10));
    setVenue('');
    setCity('');
    setStateCode('');
    setCountry('');
    setTour('');
    setEventType('full_show');
    setVideoUrl('');
    setExtraPartsText('');
    setCustomPosterUrl('');
    setNugsReleaseId('');
    setBmfsdbUuid('');
    setWeather('');
    setMoonPhase('');
    setNotes('');
    setSetlistText('');
    setSet1Offset('0');
    setSet2Offset('0');
    setEncoreOffset('0');
  };

  const stagedKeys = Object.keys(stagedOverrides);
  const exportPayload = useMemo(
    () => buildOverridesJsonExport(stagedOverrides),
    [stagedOverrides]
  );

  if (!open) return null;

  const handleAutoFetch = async () => {
    setFetchLoading(true);
    setFetchStatus(null);
    try {
      const res = await fetch('/api/dev/fetch-meta', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          fetchUrl.trim() ? { url: fetchUrl.trim() } : { date: date.trim() }
        ),
      });
      const data = await res.json();
      if (!res.ok) {
        setFetchStatus(data.error || 'Metadata preview failed.');
        return;
      }
      const preview = data.preview ?? {};
      if (preview.date && !date) setDate(preview.date);
      if (preview.nugsReleaseId) setNugsReleaseId(String(preview.nugsReleaseId));
      if (preview.bmfsdbUuid) setBmfsdbUuid(String(preview.bmfsdbUuid));
      if (preview.posterUrl && !customPosterUrl) setCustomPosterUrl(String(preview.posterUrl));
      if (preview.tour) setTour(String(preview.tour));
      if (preview.weather) setWeather(String(preview.weather));
      if (preview.moonPhase) setMoonPhase(String(preview.moonPhase));
      if (preview.setlist && !setlistText) {
        setSetlistText(
          `Set 1:\n${String(preview.setlist)
            .split('|')
            .map((s) => s.trim())
            .filter(Boolean)
            .join('\n')}`
        );
      }
      setFetchStatus(`Auto-fetched preview from ${data.source}. Review fields and click Stage Changes.`);
    } catch (err) {
      setFetchStatus(`Auto-fetch error: ${err instanceof Error ? err.message : 'Network error'}`);
    } finally {
      setFetchLoading(false);
    }
  };

  const handleStage = () => {
    const cleanDate = date.trim();
    const cleanVenue = venue.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(cleanDate)) {
      setStageMessage('Please enter a valid YYYY-MM-DD show date.');
      return;
    }
    if (!cleanVenue) {
      setStageMessage('Please enter a venue name.');
      return;
    }

    const resolvedId =
      showId.trim() ||
      `${cleanDate}-studio-${cleanVenue.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20)}`;

    const parsedSetlist = setlistText.trim() ? parseEditorSetlist(setlistText) : null;
    const extraPartUrls = extraPartsText
      .split(/\r?\n/)
      .map((u) => u.trim())
      .filter(Boolean);

    const s1 = Number(set1Offset) || 0;
    const s2 = Number(set2Offset) || 0;
    const enc = Number(encoreOffset) || 0;
    const hasCustomOffsets = s1 !== 0 || s2 !== 0 || enc !== 0;

    const override: ShowOverride = {
      id: resolvedId,
      isNew: isNewMode,
      artist: 'Billy Strings',
      date: cleanDate,
      year: parseShowYear(cleanDate),
      venue: cleanVenue,
      city: city.trim() || undefined,
      state: stateCode.trim() || undefined,
      country: country.trim() || undefined,
      tour: tour.trim() || undefined,
      eventType,
      videoUrl: videoUrl.trim() || undefined,
      customPosterUrl: customPosterUrl.trim() || undefined,
      nugsReleaseId: nugsReleaseId.trim() || undefined,
      bmfsdbUuid: bmfsdbUuid.trim() || undefined,
      weather: weather.trim() || undefined,
      moonPhase: moonPhase.trim() || undefined,
      notes: notes.trim() || undefined,
      ...(parsedSetlist && parsedSetlist.sets.length > 0
        ? {
            sets: parsedSetlist.sets,
            setlist: parsedSetlist.setlist,
            ...(parsedSetlist.trackDurations.length > 0
              ? { trackDurations: parsedSetlist.trackDurations }
              : {}),
            trackSets: parsedSetlist.trackSets,
          }
        : {}),
      ...(hasCustomOffsets
        ? {
            timing: {
              source: 'calibrated',
              sourceLabel: 'Calibrated',
              setOffsetsSeconds: { set1: s1, set2: s2, encore: enc },
            },
          }
        : {}),
      ...(extraPartUrls.length > 0
        ? {
            parts: [
              {
                id: resolvedId,
                venue: `${cleanVenue} (Part 1)`,
                videoUrl: videoUrl.trim() || undefined,
              },
              ...extraPartUrls.map((u, idx) => ({
                id: `${resolvedId}-part-${idx + 2}`,
                venue: `${cleanVenue} (Part ${idx + 2})`,
                videoUrl: u,
              })),
            ],
          }
        : {}),
      updatedAt: new Date().toISOString(),
    };

    onStageOverride(override);
    setShowId(resolvedId);
    setStageMessage(`Staged "${cleanDate} · ${cleanVenue}" live in browser preview!`);
  };

  const handleDownloadJsonPatch = () => {
    const blob = new Blob([`${JSON.stringify(exportPayload, null, 2)}\n`], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'overrides.json';
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleGithubPush = async () => {
    setPushLoading(true);
    setPushResult(null);
    try {
      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (adminSecret.trim()) headers['x-dev-admin-secret'] = adminSecret.trim();
      if (githubPat.trim()) headers['x-github-pat'] = githubPat.trim();

      const res = await fetch('/api/dev/github-push', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          filePath: 'data/overrides.json',
          branch: githubBranch.trim() || 'dev',
          owner: githubOwner.trim() || undefined,
          repo: githubRepo.trim() || undefined,
          commitMessage: commitMessage.trim() || 'chore(archive-studio): update overrides.json',
          content: exportPayload,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPushResult({ ok: false, text: data.error || 'GitHub push failed.' });
        return;
      }
      setPushResult({
        ok: true,
        text: `Committed to branch "${data.branch}" (${String(data.commitSha || '').slice(0, 7)})`,
        url: data.commitUrl,
      });
    } catch (err) {
      setPushResult({
        ok: false,
        text: err instanceof Error ? err.message : 'Network error during GitHub push.',
      });
    } finally {
      setPushLoading(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Archive Studio Editor"
      data-testid="archive-studio-drawer"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      className="fixed inset-0 z-[60] flex justify-end bg-black/70 backdrop-blur-sm"
    >
      <div className="w-full max-w-2xl h-full bg-[#0e0e13] border-l border-white/[0.1] flex flex-col shadow-2xl">
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-400/15 border border-amber-400/35 flex items-center justify-center text-amber-300">
              <Wrench className="w-4 h-4" aria-hidden="true" />
            </div>
            <div>
              <h2 className="font-serif text-lg font-semibold text-[#f4f4f0]">
                Archive Studio <span className="font-mono text-xs text-amber-400">DEV</span>
              </h2>
              <p className="text-[11px] text-zinc-400">
                Stage show edits live, export JSON patches, or push to GitHub{' '}
                <code className="text-amber-300">dev</code> branch.
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Archive Studio"
            className="w-9 h-9 rounded-lg flex items-center justify-center text-zinc-400 hover:text-white hover:bg-white/[0.08] cursor-pointer"
          >
            <X className="w-5 h-5" aria-hidden="true" />
          </button>
        </div>

        {/* Studio Navigation Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-white/[0.07] flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {(
              [
                { id: 'editor', label: isNewMode ? 'New Show' : 'Edit Show', icon: Wrench },
                { id: 'diff', label: `Staged Diff (${stagedKeys.length})`, icon: Code2 },
                { id: 'push', label: 'Push / Export', icon: GitCommitHorizontal },
              ] as Array<{ id: StudioTab; label: string; icon: typeof Wrench }>
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setTab(id)}
                className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                  tab === id
                    ? 'bg-amber-400 text-zinc-950 font-semibold'
                    : 'bg-white/[0.06] text-zinc-300 hover:bg-white/[0.12]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => {
              resetToNewShow();
              setTab('editor');
            }}
            className="inline-flex items-center gap-1 h-8 px-2.5 rounded-lg border border-white/[0.12] hover:bg-white/[0.08] text-xs text-zinc-200 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
            <span>Add New Show</span>
          </button>
        </div>

        {/* Drawer Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {tab === 'editor' && (
            <>
              {/* Auto-Fetch Preview Helper */}
              <div className="p-3.5 rounded-xl bg-[#14141b] border border-white/[0.08] space-y-2">
                <p className="text-xs font-medium text-zinc-200 flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-amber-400" aria-hidden="true" />
                  <span>Auto-Fetch Metadata Preview</span>
                </p>
                <div className="flex gap-2">
                  <input
                    type="url"
                    value={fetchUrl}
                    onChange={(e) => setFetchUrl(e.target.value)}
                    placeholder="Paste BMFSDB, YouTube, Nugs, or Relisten URL (or leave blank to fetch by Date)"
                    className="flex-1 h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 text-xs text-zinc-100 placeholder:text-zinc-600 focus:outline-none focus:border-amber-400"
                  />
                  <button
                    type="button"
                    disabled={fetchLoading}
                    onClick={handleAutoFetch}
                    className="h-9 px-3.5 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] disabled:opacity-50 text-xs font-medium text-white shrink-0 cursor-pointer"
                  >
                    {fetchLoading ? 'Fetching...' : 'Auto-Fetch'}
                  </button>
                </div>
                {fetchStatus && <p className="text-[11px] text-amber-300">{fetchStatus}</p>}
              </div>

              {/* Core Fields Grid */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400">Show Date (YYYY-MM-DD) *</span>
                  <input
                    type="text"
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                    placeholder="2023-03-07"
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400">Event Type</span>
                  <select
                    value={eventType}
                    onChange={(e) => setEventType(e.target.value as ShowEventType)}
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                  >
                    <option value="full_show">Full Show</option>
                    <option value="festival">Festival</option>
                    <option value="concert_film">Concert Film</option>
                    <option value="radio_session">Radio / Studio Session</option>
                    <option value="partial">Partial Recording</option>
                  </select>
                </label>

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-zinc-400">Venue *</span>
                  <input
                    type="text"
                    value={venue}
                    onChange={(e) => setVenue(e.target.value)}
                    placeholder="Georgia Theatre"
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400">City</span>
                  <input
                    type="text"
                    value={city}
                    onChange={(e) => setCity(e.target.value)}
                    placeholder="Athens"
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">State</span>
                    <input
                      type="text"
                      value={stateCode}
                      onChange={(e) => setStateCode(e.target.value)}
                      placeholder="GA"
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Country</span>
                    <input
                      type="text"
                      value={country}
                      onChange={(e) => setCountry(e.target.value)}
                      placeholder="USA"
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                    />
                  </label>
                </div>

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-zinc-400">Primary Video URL (YouTube, Google Drive, or HLS)</span>
                  <input
                    type="url"
                    value={videoUrl}
                    onChange={(e) => setVideoUrl(e.target.value)}
                    placeholder="https://drive.google.com/file/d/... or https://youtube.com/watch?v=..."
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-zinc-400">Additional Multi-Part URLs (optional, one per line)</span>
                  <textarea
                    rows={2}
                    value={extraPartsText}
                    onChange={(e) => setExtraPartsText(e.target.value)}
                    placeholder="https://youtube.com/watch?v=... (Part 2)&#10;https://youtube.com/watch?v=... (Part 3)"
                    className="w-full bg-[#14141a] border border-white/[0.1] rounded-lg p-2.5 font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400">Nugs Release ID</span>
                  <input
                    type="text"
                    value={nugsReleaseId}
                    onChange={(e) => setNugsReleaseId(e.target.value)}
                    placeholder="31782"
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400">BMFSDB UUID</span>
                  <input
                    type="text"
                    value={bmfsdbUuid}
                    onChange={(e) => setBmfsdbUuid(e.target.value)}
                    placeholder="uuid from bmfsdb.com/setlist/..."
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-zinc-400">Custom Poster URL</span>
                  <input
                    type="url"
                    value={customPosterUrl}
                    onChange={(e) => setCustomPosterUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs">
                  <span className="text-zinc-400">Tour</span>
                  <input
                    type="text"
                    value={tour}
                    onChange={(e) => setTour(e.target.value)}
                    placeholder="Winter Tour 2023"
                    className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Weather</span>
                    <input
                      type="text"
                      value={weather}
                      onChange={(e) => setWeather(e.target.value)}
                      placeholder="64°F Clear"
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Moon Phase</span>
                    <input
                      type="text"
                      value={moonPhase}
                      onChange={(e) => setMoonPhase(e.target.value)}
                      placeholder="Full Moon"
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 text-zinc-100 focus:outline-none focus:border-amber-400"
                    />
                  </label>
                </div>

                {/* Per-Set Chapter Offsets */}
                <div className="sm:col-span-2 grid grid-cols-3 gap-2">
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Set 1 Offset (s)</span>
                    <input
                      type="number"
                      value={set1Offset}
                      onChange={(e) => setSet1Offset(e.target.value)}
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Set 2 Offset (s)</span>
                    <input
                      type="number"
                      value={set2Offset}
                      onChange={(e) => setSet2Offset(e.target.value)}
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Encore Offset (s)</span>
                    <input
                      type="number"
                      value={encoreOffset}
                      onChange={(e) => setEncoreOffset(e.target.value)}
                      className="w-full h-9 bg-[#14141a] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>
                </div>

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-zinc-400">
                    Structured Setlist (use Set 1:, Set 2:, Encore:, &gt; segues, (Artist), [MM:SS])
                  </span>
                  <textarea
                    rows={6}
                    value={setlistText}
                    onChange={(e) => setSetlistText(e.target.value)}
                    placeholder="Set 1:&#10;Dust In A Baggie [04:12]&#10;Turmoil & Tinfoil > [14:30]&#10;&#10;Encore:&#10;Freedom"
                    className="w-full bg-[#14141a] border border-white/[0.1] rounded-lg p-3 font-mono text-xs text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>

                <label className="space-y-1 text-xs sm:col-span-2">
                  <span className="text-zinc-400">Show Notes</span>
                  <textarea
                    rows={2}
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Sit-ins, venue notes, recording details..."
                    className="w-full bg-[#14141a] border border-white/[0.1] rounded-lg p-2.5 text-zinc-100 focus:outline-none focus:border-amber-400"
                  />
                </label>
              </div>

              {stageMessage && (
                <div className="p-3 rounded-lg bg-emerald-500/15 border border-emerald-400/30 text-xs text-emerald-200 flex items-center gap-2">
                  <Check className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span>{stageMessage}</span>
                </div>
              )}

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  data-testid="studio-stage-btn"
                  onClick={handleStage}
                  className="h-10 px-5 rounded-lg bg-amber-400 hover:bg-amber-300 text-zinc-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  Stage Changes Live
                </button>
              </div>
            </>
          )}

          {tab === 'diff' && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs text-zinc-400">
                  {stagedKeys.length} staged {stagedKeys.length === 1 ? 'override' : 'overrides'} in
                  browser preview
                </p>
                {stagedKeys.length > 0 && (
                  <button
                    type="button"
                    onClick={onResetAllStaged}
                    className="inline-flex items-center gap-1 text-xs text-rose-300 hover:text-rose-200 cursor-pointer"
                  >
                    <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                    <span>Reset All Staged</span>
                  </button>
                )}
              </div>

              {stagedKeys.length > 0 ? (
                <>
                  <div className="space-y-2">
                    {Object.values(stagedOverrides).map((ov) => (
                      <div
                        key={ov.id}
                        className="flex items-center justify-between gap-2 p-3 rounded-lg bg-[#15151d] border border-white/[0.08]"
                      >
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-zinc-100 truncate">
                            {ov.date || 'Override'} · {ov.venue || ov.id}
                          </p>
                          <p className="text-[11px] font-mono text-zinc-400">{ov.id}</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onRemoveStagedOverride(ov.id)}
                          aria-label={`Remove staged override ${ov.id}`}
                          className="w-8 h-8 rounded-lg flex items-center justify-center text-zinc-400 hover:text-rose-300 hover:bg-white/[0.08] cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" aria-hidden="true" />
                        </button>
                      </div>
                    ))}
                  </div>

                  <pre className="p-3.5 rounded-xl bg-[#09090d] border border-white/[0.08] text-[11px] font-mono text-amber-200/90 overflow-x-auto max-h-96">
                    {JSON.stringify(exportPayload, null, 2)}
                  </pre>
                </>
              ) : (
                <div className="p-8 rounded-xl bg-[#14141a] border border-white/[0.07] text-center text-xs text-zinc-500">
                  No staged changes yet. Edit a show or click “Add New Show” to stage an override.
                </div>
              )}
            </div>
          )}

          {tab === 'push' && (
            <div className="space-y-4">
              {/* Fallback 1: Local JSON Patch Download */}
              <div className="p-4 rounded-xl bg-[#14141b] border border-white/[0.08] flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">Download JSON Patch</h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Save staged edits as <code className="text-amber-300">overrides.json</code> to
                    commit manually via git.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleDownloadJsonPatch}
                  className="inline-flex items-center gap-1.5 h-9 px-4 rounded-lg bg-white/[0.1] hover:bg-white/[0.18] text-xs font-medium text-white cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" aria-hidden="true" />
                  <span>Download overrides.json</span>
                </button>
              </div>

              {/* Direct GitHub Push to dev Branch */}
              <div className="p-4 rounded-xl bg-[#14141b] border border-white/[0.08] space-y-3">
                <div>
                  <h3 className="text-sm font-semibold text-zinc-100">
                    Push Directly to GitHub Branch
                  </h3>
                  <p className="text-xs text-zinc-400 mt-0.5">
                    Commits <code className="text-amber-300">data/overrides.json</code> directly to
                    your non-production branch (protected <code className="text-zinc-300">main</code>{' '}
                    is blocked). Credentials are never saved to localStorage.
                  </p>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Target Branch</span>
                    <input
                      type="text"
                      value={githubBranch}
                      onChange={(e) => setGithubBranch(e.target.value)}
                      placeholder="dev"
                      className="w-full h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">Dev Admin Secret (if configured)</span>
                    <input
                      type="password"
                      value={adminSecret}
                      onChange={(e) => setAdminSecret(e.target.value)}
                      placeholder="DEV_ADMIN_SECRET"
                      autoComplete="off"
                      className="w-full h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">GitHub Owner (optional if in server env)</span>
                    <input
                      type="text"
                      value={githubOwner}
                      onChange={(e) => setGithubOwner(e.target.value)}
                      placeholder="username-or-org"
                      className="w-full h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>

                  <label className="space-y-1 text-xs">
                    <span className="text-zinc-400">GitHub Repo (optional if in server env)</span>
                    <input
                      type="text"
                      value={githubRepo}
                      onChange={(e) => setGithubRepo(e.target.value)}
                      placeholder="strings-archive"
                      className="w-full h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>

                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="text-zinc-400">
                      Optional In-Memory GitHub PAT (leave blank to use server GITHUB_TOKEN)
                    </span>
                    <input
                      type="password"
                      value={githubPat}
                      onChange={(e) => setGithubPat(e.target.value)}
                      placeholder="github_pat_..."
                      autoComplete="off"
                      className="w-full h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 font-mono text-zinc-100"
                    />
                  </label>

                  <label className="space-y-1 text-xs sm:col-span-2">
                    <span className="text-zinc-400">Commit Message</span>
                    <input
                      type="text"
                      value={commitMessage}
                      onChange={(e) => setCommitMessage(e.target.value)}
                      className="w-full h-9 bg-[#0a0a0e] border border-white/[0.1] rounded-lg px-3 text-zinc-100"
                    />
                  </label>
                </div>

                {pushResult && (
                  <div
                    className={`p-3 rounded-lg text-xs border ${
                      pushResult.ok
                        ? 'bg-emerald-500/15 border-emerald-400/30 text-emerald-200'
                        : 'bg-rose-500/15 border-rose-400/30 text-rose-200'
                    }`}
                  >
                    <p>{pushResult.text}</p>
                    {pushResult.url && (
                      <a
                        href={pushResult.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="underline mt-1 inline-block"
                      >
                        View Commit on GitHub
                      </a>
                    )}
                  </div>
                )}

                <button
                  type="button"
                  disabled={pushLoading || stagedKeys.length === 0}
                  onClick={handleGithubPush}
                  className="w-full h-10 rounded-lg bg-amber-400 hover:bg-amber-300 disabled:opacity-40 text-zinc-950 text-xs font-semibold transition-colors cursor-pointer"
                >
                  {pushLoading
                    ? 'Pushing to GitHub...'
                    : `Push ${stagedKeys.length} Staged ${
                        stagedKeys.length === 1 ? 'Override' : 'Overrides'
                      } to "${githubBranch || 'dev'}"`}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
