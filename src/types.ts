export type LayoutMode = 'tv' | 'desktop' | 'mobile';

export type ShowEventType =
  | 'full_show'
  | 'festival'
  | 'concert_film'
  | 'radio_session'
  | 'partial';

export type SongBadge = 'FTP' | 'OTP' | 'Bust-Out' | 'Tease';

export type TimingSource =
  | 'verified_chapters'
  | 'nugs_duration_sync'
  | 'relisten_duration_sync'
  | 'calibrated'
  | 'estimated_even_split';

export interface StructuredSong {
  position: number;
  title: string;
  originalArtist?: string;
  segue?: boolean;
  durationSeconds?: number;
  gapShows?: number;
  badge?: SongBadge;
  notes?: string;
  bmfsdbSongUuid?: string;
  /** Explicit per-song start timestamp in seconds (overrides cumulative duration math) */
  videoTimestampSeconds?: number;
}

export interface SetlistSet {
  name: string; // e.g., "Set 1", "Set 2", "Set 3", "Encore"
  setNumber: number; // 1, 2, 3, 4 (Encore), 5 (Encore 2)
  songs: StructuredSong[];
}

export interface SetOffsetsSeconds {
  set1?: number;
  set2?: number;
  set3?: number;
  encore?: number;
  encore2?: number;
}

export interface ShowTiming {
  source: TimingSource;
  setOffsetsSeconds?: SetOffsetsSeconds;
  /** Optional explicit timestamps by song index (0-based) for YouTube chapter extracts or manual pins */
  explicitTimestamps?: Record<number, number>;
  sourceLabel?: string;
}

export interface ShowReview {
  id?: string;
  author?: string;
  rating?: number;
  date?: string;
  text: string;
  source?: 'nugs' | 'bmfsdb' | 'archive' | 'manual';
}

export interface VideoPart {
  id: string;
  label: string;
  url: string;
  sourceType: 'youtube' | 'drive' | 'direct';
  durationSeconds?: number;
}

export interface VideoSource {
  type: 'youtube' | 'drive' | 'direct';
  label?: string;
  url?: string;
  parts?: VideoPart[];
}

export interface AudioTrack {
  position: number;
  title: string;
  durationSeconds: number;
  setName?: string;
  mp3Url?: string;
  flacUrl?: string;
}

export interface AudioSource {
  id: string;
  provider: 'nugs' | 'relisten' | 'archive' | 'personal_sbd';
  identifier?: string;
  label: string;
  taper?: string;
  sourceRig?: string;
  lineage?: string;
  avgRating?: number;
  isSoundboard?: boolean;
  durationSeconds?: number;
  externalUrl?: string;
  tracks?: AudioTrack[];
}

export interface Show {
  id: string;
  artist: string;
  date: string;
  venue: string;
  city: string;
  state: string;
  country?: string;
  tour?: string;
  eventType?: ShowEventType;
  videoUrl?: string;
  thumbnailUrl?: string;
  notes?: string;
  bandMembers?: string;
  setlist?: string;
  reviews?: string;
  year: number;
  sourceType?: 'drive' | 'youtube' | 'recap' | 'direct';
  /** Canonical v2 cross-archive identifiers */
  bmfsdbUuid?: string;
  nugsReleaseId?: string;
  relistenDateSlug?: string;
  archiveIdentifiers?: string[];
  /** Structured sets (Set 1, Set 2, Set 3, Encore) */
  sets?: SetlistSet[];
  /** Priority timing engine configuration */
  timing?: ShowTiming;
  /** Rich contextual show metadata */
  posterUrl?: string;
  customPosterUrl?: string;
  weather?: string;
  moonPhase?: string;
  bmfsdbRating?: number;
  attendees?: number;
  reviewsList?: ShowReview[];
  /** Unified multi-source video & audio sources */
  videoSources?: VideoSource[];
  audioSources?: AudioSource[];
  /** Optional per-song track durations in seconds (aligned 1:1 with parsed setlist) */
  trackDurations?: number[];
  /** Optional per-song set markers (1 = Set 1, 2 = Set 2, 3 = Set 3, 4 = Encore) */
  trackSets?: number[];
  /** Legacy alias for nugsReleaseId */
  nugsShowId?: string;
  /** Legacy alias for official show artwork URL */
  nugsArtworkUrl?: string;
  /** Optional direct HLS (.m3u8) or MP4/M4A stream URL */
  directStreamUrl?: string;
}

/** Lightweight catalog record stored in public/data/shows-index.json */
export interface ShowIndexEntry {
  id: string;
  artist: string;
  date: string;
  year: number;
  venue: string;
  city: string;
  state: string;
  country?: string;
  tour?: string;
  eventType: ShowEventType;
  videoUrl?: string;
  sourceType?: 'drive' | 'youtube' | 'direct';
  hasYouTube: boolean;
  hasDrive: boolean;
  hasPlayableVideo: boolean;
  playablePartCount: number;
  partIds?: string[];
  parts?: Array<{
    id: string;
    venue: string;
    videoUrl?: string;
    sourceType?: 'drive' | 'youtube' | 'direct';
  }>;
  hasSetlist: boolean;
  songCount: number;
  /** Compact pipe-separated setlist for instant client-side song search & multi-song finder */
  setlist?: string;
  nugsReleaseId?: string;
  bmfsdbUuid?: string;
  relistenDateSlug?: string;
  archiveIdentifiers?: string[];
  posterUrl?: string;
  hasChapters: boolean;
  timingSource?: TimingSource;
}

/** Full per-year shard stored in public/data/years/{YYYY}.json */
export interface YearDetailShow extends Show {
  groupKey: string;
  displayVenue: string;
  parts: Show[];
}

export interface YearShardFile {
  version: number;
  year: number;
  generatedAt: string;
  shows: Record<string, YearDetailShow>;
}

export interface ShowsIndexFile {
  version: number;
  generatedAt: string;
  totalShows: number;
  hiddenRecapCount: number;
  shows: ShowIndexEntry[];
}

/** Protected manual override record stored in data/overrides.json */
export interface ShowOverride {
  /** Match by canonical show id (e.g., "2023-03-07-1258") or date */
  id: string;
  /** Set true when adding a brand new show not present in base catalog */
  isNew?: boolean;
  artist?: string;
  date?: string;
  year?: number;
  venue?: string;
  city?: string;
  state?: string;
  country?: string;
  tour?: string;
  eventType?: ShowEventType;
  videoUrl?: string;
  directStreamUrl?: string;
  sourceType?: 'drive' | 'youtube' | 'direct';
  parts?: Array<{
    id: string;
    venue: string;
    videoUrl?: string;
    sourceType?: 'drive' | 'youtube' | 'direct';
  }>;
  customPosterUrl?: string;
  posterUrl?: string;
  nugsReleaseId?: string;
  bmfsdbUuid?: string;
  relistenDateSlug?: string;
  archiveIdentifiers?: string[];
  notes?: string;
  bandMembers?: string;
  weather?: string;
  moonPhase?: string;
  bmfsdbRating?: number;
  attendees?: number;
  setlist?: string;
  sets?: SetlistSet[];
  timing?: ShowTiming;
  trackDurations?: number[];
  trackSets?: number[];
  reviewsList?: ShowReview[];
  audioSources?: AudioSource[];
  videoSources?: VideoSource[];
  updatedAt?: string;
}

export interface OverridesFile {
  version: number;
  description: string;
  updatedAt: string;
  overrides: Record<string, ShowOverride>;
}

export interface GroupedShow {
  /** Stable key based on date + normalized base venue */
  groupKey: string;
  /** Canonical representative show (Part 1 or first playable part, enriched with merged setlist/notes) */
  primaryShow: Show;
  /** Clean venue name with trailing "(Part N)" removed */
  displayVenue: string;
  /** All non-recap parts belonging to this performance, sorted Part 1..N */
  parts: Show[];
  /** Number of playable video parts in this performance */
  playablePartCount: number;
  /** Whether any part is playable */
  hasPlayableVideo: boolean;
  hasYouTube: boolean;
  hasDrive: boolean;
  /** Whether verified or custom track chapter timings exist for this performance */
  hasChapters: boolean;
}

export interface Chapter {
  index: number;
  title: string;
  startTime: number;
  endTime: number;
  duration: number;
  setNumber?: number;
  setName?: string;
  /** True when timestamps come from verified/user/nugs/relisten durations rather than estimated */
  isExact: boolean;
  timingSource: TimingSource;
  originalArtist?: string;
  segue?: boolean;
  badge?: SongBadge;
  gapShows?: number;
  notes?: string;
}

export interface SimilarShowMatch {
  group: GroupedShow;
  overlapCount: number;
  matchingSongs: string[];
  similarityScore: number;
}

export interface NugsShowMetadata {
  date: string;
  nugsShowId: string;
  artworkUrl?: string;
  totalDurationSeconds?: number;
  trackDurations?: number[];
  trackSets?: number[];
  trackTitles?: string[];
  hasVideoOnDemand?: boolean;
}

export interface CustomShowTiming {
  durations: number[];
  sets?: number[];
  setOffsetsSeconds?: SetOffsetsSeconds;
  explicitTimestamps?: Record<number, number>;
  timingSource?: TimingSource;
  sourceLabel?: string;
}

export interface YearGroup {
  year: number;
  shows: Show[];
}
