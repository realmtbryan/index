const DRIVE_ID_REGEX = /^[A-Za-z0-9_-]{10,80}$/;

const ALLOWED_META_HOSTS = new Set([
  'bmfsdb.com',
  'www.bmfsdb.com',
  'play.nugs.net',
  'catalog.nugs.net',
  'api.relisten.net',
  'relisten.net',
  'archive.org',
  'youtube.com',
  'www.youtube.com',
  'youtu.be',
  'm.youtube.com',
]);

const ALLOWED_GITHUB_FILE_PATTERNS = [
  /^data\/overrides\.json$/,
  /^public\/data\/years\/\d{4}\.json$/,
  /^public\/data\/shows-index\.json$/,
];

const PROTECTED_BRANCHES = new Set(['main', 'master', 'production', 'prod']);

export function isValidDriveFileId(id?: string | null): boolean {
  if (!id || typeof id !== 'string') return false;
  return DRIVE_ID_REGEX.test(id.trim());
}

/**
 * Strictly validate outbound URLs used by /api/dev/fetch-meta to allow only
 * verified music archive domains over HTTP(S).
 */
export function isAllowedFetchMetaUrl(rawUrl?: string | null): URL | null {
  if (!rawUrl || typeof rawUrl !== 'string') return null;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_META_HOSTS.has(host)) return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Strictly allowlist target file paths and non-production branches for /api/dev/github-push.
 */
export function isAllowedGithubTarget(filePath: string, branch: string): {
  ok: boolean;
  reason?: string;
} {
  const cleanPath = String(filePath || '').trim().replace(/^\/+/, '');
  const cleanBranch = String(branch || '').trim();

  if (!cleanPath || cleanPath.includes('..') || cleanPath.includes('\\')) {
    return { ok: false, reason: 'Invalid target file path.' };
  }
  if (!ALLOWED_GITHUB_FILE_PATTERNS.some((re) => re.test(cleanPath))) {
    return {
      ok: false,
      reason: 'Only data/overrides.json or public/data/years/{YYYY}.json can be updated via Archive Studio.',
    };
  }
  if (!cleanBranch || !/^[A-Za-z0-9._/-]{1,80}$/.test(cleanBranch)) {
    return { ok: false, reason: 'Invalid branch name.' };
  }
  if (PROTECTED_BRANCHES.has(cleanBranch.toLowerCase())) {
    return {
      ok: false,
      reason: `Direct writes to protected branch "${cleanBranch}" are disabled. Push to "dev" instead.`,
    };
  }

  return { ok: true };
}
