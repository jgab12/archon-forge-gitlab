/**
 * Runs every read operation against a real GitLab project and checks each response
 * against the contract. Proves the response parsing matches what GitLab actually returns.
 *
 *   bun run scripts/live-read-smoke.ts [host] [project] [--api-origin=<url>]
 *
 * Defaults to gitlab.com and `gitlab-org/cli`. With GITLAB_TOKEN set it authenticates;
 * without one it sends no Authorization header, which gitlab.com accepts for public projects.
 * It never writes.
 */
import { forgeResponseSchema, type ForgeRequest } from '@archon/forge/operations';
import { configureApiOrigin, location } from '../src/api';
import { handleGitLabOperation } from '../src/operations';

const rawArgs = process.argv.slice(2);
const positional = rawArgs.filter(arg => !arg.startsWith('--'));
const flags = rawArgs.filter(arg => arg.startsWith('--'));
let origin: string | undefined;
for (const flag of flags) {
  if (flag.startsWith('--api-origin=')) {
    origin = flag.slice('--api-origin='.length);
  } else {
    console.error(`unknown option: ${flag}`);
    console.error('usage: bun run scripts/live-read-smoke.ts [host] [project] [--api-origin=<url>]');
    process.exit(2);
  }
}

const host = positional[0] ?? 'gitlab.com';
const path = positional[1] ?? 'gitlab-org/cli';
if (origin) configureApiOrigin(origin);
const repo = { host, path };
const where = location(repo);
const token = process.env.GITLAB_TOKEN;
const api = `${where.api}/projects/${where.id}`;
const API_TIMEOUT_MS = 30_000;

const anonymousFetch: typeof fetch = Object.assign(
  async (input: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.delete('authorization');
    return fetch(input, { ...init, headers });
  },
  { preconnect: fetch.preconnect }
);
const options = token ? { token } : { token: 'anonymous', fetch: anonymousFetch };

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    signal: AbortSignal.timeout(API_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`${url} -> ${String(response.status)}`);
  return response.json();
}

const [merged] = (await getJson(`${api}/merge_requests?state=merged&per_page=1`)) as {
  iid: number;
  sha: string | null;
  diff_refs?: { head_sha?: string | null } | null;
  source_branch: string;
  source_project_id: number;
}[];
const [opened] = (await getJson(`${api}/merge_requests?state=opened&per_page=1`)) as { iid: number }[];
const [issue] = (await getJson(`${api}/issues?state=all&per_page=1`)) as { iid: number; labels: string[] }[];
const project = (await getJson(api)) as { default_branch: string };
const [mergedToDefault] = opened
  ? ([] as { iid: number }[])
  : ((await getJson(
      `${api}/merge_requests?state=merged&target_branch=${encodeURIComponent(project.default_branch)}&per_page=1`
    )) as { iid: number }[]);
// The project-wide job list needs a token even on a public project; a pipeline's job list does not.
const [pipeline] = (await getJson(`${api}/pipelines?status=success&per_page=1`)) as { id: number }[];
const [job] = pipeline
  ? ((await getJson(`${api}/pipelines/${String(pipeline.id)}/jobs?per_page=1`)) as { id: number; name: string }[])
  : [];
if (!merged || !issue) throw new Error('the project needs at least one merged MR and an issue');
const mergedSha = merged.sha ?? merged.diff_refs?.head_sha;
if (!mergedSha) throw new Error(`merged MR !${String(merged.iid)} has no head SHA`);
const source = (await getJson(`${where.api}/projects/${String(merged.source_project_id)}`)) as {
  path_with_namespace: string;
};
const headRepo = { host, path: source.path_with_namespace };
const mrForChecks = opened ?? mergedToDefault ?? merged;
const mrForMergeState = opened ?? mergedToDefault;
if (!mrForMergeState) {
  console.log('skip     pr.merge-state: no open MR or merged MR targeting the default branch');
}

const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
const pr = (number: number) => ({ repo, number });
const requests: ForgeRequest[] = [
  { operationId: 'pr.view#', op: 'pr.view', selector: { kind: 'number', ref: pr(merged.iid) } },
  {
    operationId: 'pr.view-head',
    op: 'pr.view',
    selector: { kind: 'head', repo, headRepo, head: merged.source_branch, state: 'any' },
  },
  { operationId: 'pr.files', op: 'pr.files', ref: pr(mrForChecks.iid) },
  { operationId: 'pr.threads', op: 'pr.threads', ref: pr(merged.iid) },
  { operationId: 'pr.reviews', op: 'pr.reviews', ref: pr(merged.iid) },
  ...(mrForMergeState
    ? ([{ operationId: 'pr.merge-state', op: 'pr.merge-state', ref: pr(mrForMergeState.iid) }] as ForgeRequest[])
    : []),
  { operationId: 'checks.state', op: 'checks.state', ref: pr(mrForChecks.iid) },
  { operationId: 'checks.commit', op: 'checks.commit', repo, at: { kind: 'revision', revision: mergedSha } },
  { operationId: 'checks.commit-default', op: 'checks.commit', repo, at: { kind: 'default_branch' } },
  { operationId: 'workitem.view', op: 'workitem.view', ref: { repo, number: issue.iid } },
  { operationId: 'workitem.comments', op: 'workitem.comments', subject: { kind: 'issue', ref: { repo, number: issue.iid } } },
  { operationId: 'workitem.search', op: 'workitem.search', repo, text: 'token', state: 'any' },
  { operationId: 'workitem.opened', op: 'workitem.opened', repo, since },
  { operationId: 'repo.labels.list', op: 'repo.labels.list', repo },
  { operationId: 'repo.file', op: 'repo.file', repo, path: 'README.md', revision: project.default_branch },
  { operationId: 'repo.overview', op: 'repo.overview', repo, since, limit: 3 },
  ...(issue.labels[0]
    ? ([
        { operationId: 'workitem.list', op: 'workitem.list', repo, label: issue.labels[0] },
        {
          operationId: 'workitem.label.added',
          op: 'workitem.label.added',
          subject: { kind: 'issue', ref: { repo, number: issue.iid } },
          name: issue.labels[0],
        },
      ] as ForgeRequest[])
    : []),
  ...(job
    ? ([
        {
          operationId: 'checks.logs',
          op: 'checks.logs',
          repo,
          unit: { kind: 'check', id: String(job.id), name: job.name },
        },
      ] as ForgeRequest[])
    : []),
] as unknown as ForgeRequest[];

let failed = 0;
for (const raw of requests) {
  const label = raw.operationId;
  // Requests are built loosely above; the contract schema is the judge of their shape too.
  const { forgeRequestSchema } = await import('@archon/forge/operations');
  const request = forgeRequestSchema.safeParse(raw);
  if (!request.success) {
    failed++;
    console.log(`REQUEST  ${label}: ${request.error.issues.map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`);
    continue;
  }
  const response = await handleGitLabOperation(request.data, options);
  const parsed = forgeResponseSchema.safeParse(response);
  if (!parsed.success) {
    failed++;
    console.log(`SCHEMA   ${label}: ${parsed.error.issues.slice(0, 3).map(i => `${i.path.join('.')} ${i.message}`).join('; ')}`);
  } else if (!response.ok) {
    failed++;
    console.log(`ERROR    ${label}: ${response.error.kind} ${response.error.message}`);
  } else {
    const summary = JSON.stringify(response.result.value).slice(0, 140);
    console.log(`ok       ${label}: ${summary}`);
  }
}
console.log(`\n${String(requests.length - failed)}/${String(requests.length)} reads answered and matched the contract`);
process.exit(failed === 0 ? 0 : 1);
