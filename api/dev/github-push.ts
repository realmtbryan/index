import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { isAllowedGithubTarget } from '../../src/utils/serverSecurity';

interface VercelReq extends IncomingMessage {
  body?: Record<string, unknown>;
}

interface VercelRes extends ServerResponse {
  status: (code: number) => VercelRes;
  json: (data: unknown) => void;
}

function timingSafeCompare(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export default async function handler(req: VercelReq, res: VercelRes) {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed.' });
    return;
  }

  if (process.env.VERCEL_ENV === 'production' && process.env.VITE_ENABLE_DEV_STUDIO !== 'true') {
    res.status(403).json({ error: 'GitHub push endpoint is disabled in production.' });
    return;
  }

  const expectedSecret = process.env.DEV_ADMIN_SECRET?.trim() || '';
  const providedSecret = (
    (typeof req.headers['x-dev-admin-secret'] === 'string' ? req.headers['x-dev-admin-secret'] : '') ||
    (typeof req.body?.adminSecret === 'string' ? req.body.adminSecret : '')
  ).trim();

  if (expectedSecret && !timingSafeCompare(providedSecret, expectedSecret)) {
    res.status(401).json({ error: 'Invalid or missing DEV_ADMIN_SECRET.' });
    return;
  }

  const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath : 'data/overrides.json';
  const branch =
    typeof req.body?.branch === 'string' && req.body.branch.trim()
      ? req.body.branch.trim()
      : process.env.GITHUB_BRANCH || 'dev';
  const commitMessage =
    typeof req.body?.commitMessage === 'string' && req.body.commitMessage.trim()
      ? req.body.commitMessage.trim().slice(0, 160)
      : `chore(archive-studio): update ${filePath}`;
  const content = req.body?.content;

  const targetCheck = isAllowedGithubTarget(filePath, branch);
  if (!targetCheck.ok) {
    res.status(400).json({ error: targetCheck.reason });
    return;
  }

  if (content === undefined || content === null) {
    res.status(400).json({ error: 'Missing JSON content payload.' });
    return;
  }

  const serialized =
    typeof content === 'string' ? content : `${JSON.stringify(content, null, 2)}\n`;

  try {
    JSON.parse(serialized);
  } catch {
    res.status(400).json({ error: 'Payload must be valid JSON.' });
    return;
  }

  const owner = (
    (typeof req.body?.owner === 'string' ? req.body.owner : '') ||
    process.env.GITHUB_OWNER ||
    ''
  ).trim();
  const repo = (
    (typeof req.body?.repo === 'string' ? req.body.repo : '') ||
    process.env.GITHUB_REPO ||
    ''
  ).trim();
  const token = (
    process.env.GITHUB_TOKEN ||
    (typeof req.headers['x-github-pat'] === 'string' ? req.headers['x-github-pat'] : '') ||
    ''
  ).trim();

  if (!owner || !repo || !token) {
    res.status(400).json({
      error:
        'GitHub push is not configured (set GITHUB_TOKEN, GITHUB_OWNER, GITHUB_REPO in Vercel env or provide an in-session PAT). Use "Download JSON Patch" as a local fallback.',
    });
    return;
  }

  const apiBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(
    repo
  )}/contents/${filePath.split('/').map(encodeURIComponent).join('/')}`;

  try {
    const getRes = await fetch(`${apiBase}?ref=${encodeURIComponent(branch)}`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'StringsArchiveStudio/2.0',
      },
    });
    let existingSha: string | undefined;
    if (getRes.ok) {
      const meta = (await getRes.json()) as { sha?: string };
      existingSha = meta.sha;
    }

    const putRes = await fetch(apiBase, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'StringsArchiveStudio/2.0',
      },
      body: JSON.stringify({
        message: commitMessage,
        content: Buffer.from(serialized, 'utf8').toString('base64'),
        branch,
        ...(existingSha ? { sha: existingSha } : {}),
      }),
    });

    const putData = (await putRes.json()) as {
      message?: string;
      commit?: { sha?: string; html_url?: string };
    };

    if (!putRes.ok) {
      res.status(putRes.status).json({ error: putData.message || 'GitHub API rejected commit.' });
      return;
    }

    res.status(200).json({
      ok: true,
      branch,
      filePath,
      commitSha: putData.commit?.sha,
      commitUrl: putData.commit?.html_url,
    });
  } catch (err) {
    res.status(502).json({
      error: `GitHub push failed: ${err instanceof Error ? err.message : 'Network error'}`,
    });
  }
}
