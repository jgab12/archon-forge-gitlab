import { afterEach, describe, expect, test } from 'bun:test';
import {
  forgeRequestSchema,
  forgeResponseSchema,
  type ForgeRequest,
  type ForgeResponse,
} from '@archon/forge/operations';
import { matchesForgeOperationResponse } from '../vendor/forge/src/response-match';
import { clearApiOrigin, configureApiOrigin } from './api';
import { currentPluginMetadata, handleGitLabOperation } from './operations';
import { fakeGitLab, noSleep, type RecordedCall, type Route } from './test-support';

const NESTED = { host: 'gitlab.com', path: 'invokeinc/ai_solutions/factory' } as const;
const NESTED_443 = {
  host: 'gitlab.com:443',
  path: 'invokeinc/ai_solutions/factory',
  hostClaim: true as const,
};
const PR_REF = { repo: NESTED, number: 12 } as const;
const ISSUE_REF = { repo: NESTED, number: 7 } as const;
const ISSUE_SUBJECT = { kind: 'issue' as const, ref: ISSUE_REF };
const P = '/projects/invokeinc/ai_solutions/factory';
const ENCODED_PREFIX = '/api/v4/projects/invokeinc%2Fai_solutions%2Ffactory';
const UNENCODED_PREFIX = '/api/v4/projects/invokeinc/ai_solutions/factory';
const SHA = 'a'.repeat(40);
const BASE_SHA = 'b'.repeat(40);
const MARKER = '<!-- archon:nested-test -->';
const AUTHOR = { id: 10, username: 'factory-bot', name: 'Factory Bot' };

type Json = Record<string, unknown>;

async function run(
  routes: readonly Route[],
  input: Json,
  claimedHost = 'gitlab.com'
): Promise<{ request: ForgeRequest; response: ForgeResponse; fake: ReturnType<typeof fakeGitLab> }> {
  const fake = fakeGitLab(routes);
  const request = forgeRequestSchema.parse(input);
  const response = await handleGitLabOperation(request, {
    token: 'secret',
    fetch: fake.fetch,
    sleep: noSleep,
  });
  forgeResponseSchema.parse(response);
  expect(
    matchesForgeOperationResponse(request, response, currentPluginMetadata(), claimedHost)
  ).toBe(true);
  return { request, response, fake };
}

function assertEncodedProjectUrls(calls: readonly RecordedCall[], encodedPrefix = ENCODED_PREFIX) {
  const projectCalls = calls.filter(
    call =>
      call.rawPath.startsWith('/api/v4/projects/') &&
      !/^\/api\/v4\/projects\/\d+(?:\/|$)/.test(call.rawPath)
  );
  expect(projectCalls.length).toBeGreaterThan(0);
  for (const call of projectCalls) {
    expect(call.rawPath.startsWith(encodedPrefix)).toBe(true);
    expect(call.rawPath.includes(UNENCODED_PREFIX)).toBe(false);
  }
}

function mr(over: Json = {}): Json {
  return {
    id: 1200,
    iid: 12,
    project_id: 500,
    source_project_id: 500,
    target_project_id: 500,
    title: 'Nested group MR',
    description: 'Body',
    state: 'opened',
    draft: false,
    web_url: 'https://gitlab.com/invokeinc/ai_solutions/factory/-/merge_requests/12',
    source_branch: 'feat/nested',
    target_branch: 'main',
    sha: SHA,
    merge_commit_sha: null,
    squash_commit_sha: null,
    diff_refs: { head_sha: SHA, base_sha: BASE_SHA, start_sha: BASE_SHA },
    allow_collaboration: null,
    author: AUTHOR,
    labels: [],
    created_at: '2026-12-13T10:00:00.000Z',
    updated_at: '2026-12-13T10:05:00.000Z',
    merged_at: null,
    closed_at: null,
    merge_status: 'can_be_merged',
    detailed_merge_status: 'mergeable',
    has_conflicts: false,
    blocking_discussions_resolved: true,
    changes_count: '1',
    head_pipeline: null,
    ...over,
  };
}

function issue(over: Json = {}): Json {
  return {
    id: 9001,
    iid: 7,
    project_id: 500,
    title: 'Nested issue',
    description: `${MARKER}\nDetails`,
    state: 'opened',
    labels: ['factory'],
    assignees: [],
    author: AUTHOR,
    created_at: '2026-12-13T10:00:00.000Z',
    updated_at: '2026-12-13T10:05:00.000Z',
    web_url: 'https://gitlab.com/invokeinc/ai_solutions/factory/-/issues/7',
    ...over,
  };
}

describe('nested group paths (E2-04)', () => {
  afterEach(() => clearApiOrigin());

  describe('resolve over HTTPS and SSH remotes', () => {
    test.each([
      ['HTTPS .git', 'https://gitlab.com/invokeinc/ai_solutions/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['HTTPS bare', 'https://gitlab.com/invokeinc/ai_solutions/factory', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['HTTPS trailing slash', 'https://gitlab.com/invokeinc/ai_solutions/factory/', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['HTTPS explicit :443', 'https://gitlab.com:443/invokeinc/ai_solutions/factory.git', 'gitlab.com:443', 'invokeinc/ai_solutions/factory'],
      ['SSH SCP .git', 'git@gitlab.com:invokeinc/ai_solutions/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['SSH SCP bare', 'git@gitlab.com:invokeinc/ai_solutions/factory', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['SSH SCP leading slash', 'git@gitlab.com:/invokeinc/ai_solutions/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['SSH URL .git', 'ssh://git@gitlab.com/invokeinc/ai_solutions/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['SSH URL explicit :22', 'ssh://git@gitlab.com:22/invokeinc/ai_solutions/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/factory'],
      ['4-segment nested HTTPS', 'https://gitlab.com/invokeinc/ai_solutions/team/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/team/factory'],
      ['4-segment nested SSH SCP', 'git@gitlab.com:invokeinc/ai_solutions/team/factory.git', 'gitlab.com', 'invokeinc/ai_solutions/team/factory'],
    ])('%s', async (_label, remote, host, path) => {
      const { response } = await run([], { operationId: 'op-resolve', op: 'resolve', remote }, host);
      expect(response).toEqual({
        operationId: 'op-resolve',
        ok: true,
        result: {
          op: 'resolve',
          value: {
            kind: 'resolved',
            forge: 'gitlab',
            repo: { host, path },
            plugin: { name: 'gitlab', version: '1' },
          },
        },
      });
    });

    test.each([
      ['issue URL', 'https://gitlab.com/invokeinc/ai_solutions/factory/-/issues/7', 'issue' as const, 7],
      ['work item URL', 'https://gitlab.com/invokeinc/ai_solutions/factory/-/work_items/8', 'issue' as const, 8],
      ['merge request URL', 'https://gitlab.com/invokeinc/ai_solutions/factory/-/merge_requests/12', 'pr' as const, 12],
      [
        'merge request diff note URL',
        'https://gitlab.com/invokeinc/ai_solutions/factory/-/merge_requests/12/diffs#note_99',
        'pr' as const,
        12,
      ],
    ])('resolves nested subject %s', async (_label, remote, kind, number) => {
      const { response } = await run([], {
        operationId: 'op-subj',
        op: 'resolve',
        remote,
        web: true,
      });
      expect(response).toEqual({
        operationId: 'op-subj',
        ok: true,
        result: {
          op: 'resolve',
          value: {
            kind: 'resolved',
            forge: 'gitlab',
            repo: NESTED,
            plugin: { name: 'gitlab', version: '1' },
            subject: { kind, number },
          },
        },
      });
    });
  });

  describe('PR, checks, and merge operations keep nested paths URL-encoded', () => {
    test('pr.create and pr.view encode invokeinc/ai_solutions/factory on the wire', async () => {
      const created = mr();
      const { response: createRes, fake: createFake } = await run(
        [
          [`GET ${P}/merge_requests`, { body: [] }],
          [`POST ${P}/merge_requests`, { status: 201, body: created }],
          [`GET ${P}/merge_requests/12`, { body: created }],
        ],
        {
          operationId: 'op-pr-create',
          op: 'pr.create',
          repo: NESTED,
          headRepo: NESTED,
          head: 'feat/nested',
          headRevision: SHA,
          base: 'main',
          title: 'Nested group MR',
          body: 'Body',
          draft: false,
        }
      );
      expect(createRes.ok).toBe(true);
      if (createRes.ok && createRes.result.op === 'pr.create') {
        expect(createRes.result.value.pr.repo).toEqual(NESTED);
        expect(createRes.result.value.pr.head_repo).toEqual(NESTED);
      }
      assertEncodedProjectUrls(createFake.calls);

      const { response: viewRes, fake: viewFake } = await run(
        [[`GET ${P}/merge_requests/12`, { body: created }]],
        {
          operationId: 'op-pr-view',
          op: 'pr.view',
          selector: { kind: 'number', ref: PR_REF },
        }
      );
      expect(viewRes.ok).toBe(true);
      assertEncodedProjectUrls(viewFake.calls);
    });

    test('pr.create from a nested-group fork encodes both target and fork paths', async () => {
      const forkRepo = { host: 'gitlab.com', path: 'contrib/team/factory' } as const;
      const forkMr = mr({ title: 'Nested fork MR', source_project_id: 999, target_project_id: 500 });
      const { response, fake } = await run(
        [
          [`GET ${P}`, { body: { id: 500, path_with_namespace: NESTED.path } }],
          ['POST /projects/contrib/team/factory/merge_requests', { status: 201, body: forkMr }],
          [`GET ${P}/merge_requests/12`, { body: forkMr }],
          ['GET /projects/999', { body: { path_with_namespace: forkRepo.path } }],
        ],
        {
          operationId: 'op-fork-pr',
          op: 'pr.create',
          repo: NESTED,
          headRepo: forkRepo,
          head: 'feat/nested',
          headRevision: SHA,
          base: 'main',
          title: 'Nested fork MR',
          body: 'Body',
          draft: false,
        }
      );
      expect(response.ok).toBe(true);
      if (response.ok && response.result.op === 'pr.create') {
        expect(response.result.value.pr.repo).toEqual(NESTED);
        expect(response.result.value.pr.head_repo).toEqual(forkRepo);
      }
      expect(
        fake.calls.some(
          call => call.rawPath === '/api/v4/projects/contrib%2Fteam%2Ffactory/merge_requests'
        )
      ).toBe(true);
      expect(fake.calls.some(call => call.rawPath.includes('/contrib/team/factory'))).toBe(false);
    });

    test('checks.state, checks.commit, checks.logs, checks.rerun, pr.merge-state, and pr.merge', async () => {
      const pipeline = {
        id: 40,
        project_id: 500,
        sha: SHA,
        ref: 'feat/nested',
        status: 'failed',
        source: 'merge_request_event',
        web_url: 'https://gitlab.com/invokeinc/ai_solutions/factory/-/pipelines/40',
        created_at: '2026-12-13T10:00:00.000Z',
        updated_at: '2026-12-13T10:01:00.000Z',
      };
      const failedJob = {
        id: 701,
        name: 'unit',
        stage: 'test',
        status: 'failed',
        allow_failure: false,
        web_url: 'https://gitlab.com/invokeinc/ai_solutions/factory/-/jobs/701',
        created_at: '2026-12-13T10:00:05.000Z',
        started_at: '2026-12-13T10:00:10.000Z',
        finished_at: '2026-12-13T10:00:50.000Z',
        failure_reason: 'script_failure',
        pipeline: { id: 40, sha: SHA, project_id: 500 },
      };
      const retriedJob = { ...failedJob, id: 702, status: 'pending', finished_at: null };

      const { response: stateRes, fake: stateFake } = await run(
        [
          [
            `GET ${P}`,
            {
              body: {
                id: 500,
                path_with_namespace: NESTED.path,
                default_branch: 'main',
                only_allow_merge_if_pipeline_succeeds: true,
              },
            },
          ],
          [`GET ${P}/merge_requests/12`, { body: mr() }],
          [`GET ${P}/pipelines`, { body: [pipeline] }],
          [`GET ${P}/pipelines/40/jobs`, { body: [failedJob] }],
          [`GET ${P}/pipelines/40/trigger_jobs`, { body: [] }],
          [`GET ${P}/repository/commits/${SHA}/statuses`, { body: [] }],
        ],
        {
          operationId: 'op-checks-state',
          op: 'checks.state',
          ref: PR_REF,
        }
      );
      expect(stateRes.ok).toBe(true);
      assertEncodedProjectUrls(stateFake.calls);

      const { response: commitRes, fake: commitFake } = await run(
        [
          [`GET ${P}/pipelines`, { body: [{ ...pipeline, status: 'success' }] }],
          [`GET ${P}/pipelines/40/jobs`, { body: [{ ...failedJob, status: 'success' }] }],
          [`GET ${P}/pipelines/40/trigger_jobs`, { body: [] }],
          [`GET ${P}/repository/commits/${SHA}/statuses`, { body: [] }],
        ],
        {
          operationId: 'op-checks-commit',
          op: 'checks.commit',
          repo: NESTED,
          at: { kind: 'revision', revision: SHA },
        }
      );
      expect(commitRes.ok).toBe(true);
      assertEncodedProjectUrls(commitFake.calls);

      const { response: logsRes, fake: logsFake } = await run(
        [
          [`GET ${P}/jobs/701`, { body: failedJob }],
          [
            `GET ${P}/jobs/701/trace`,
            { body: 'FAIL: assertion failed\n', headers: { 'content-type': 'text/plain; charset=utf-8' } },
          ],
        ],
        {
          operationId: 'op-checks-logs',
          op: 'checks.logs',
          repo: NESTED,
          unit: { kind: 'check', id: '701', name: 'test / unit' },
          maxBytes: 4096,
        }
      );
      expect(logsRes.ok).toBe(true);
      assertEncodedProjectUrls(logsFake.calls);

      const { response: rerunRes, fake: rerunFake } = await run(
        [
          [`GET ${P}/merge_requests/12`, { body: mr({ head_pipeline: pipeline }) }],
          [`GET ${P}/jobs/701`, { body: failedJob }],
          [`GET ${P}/pipelines/40/jobs`, [{ body: [failedJob] }, { body: [failedJob, retriedJob] }]],
          [`POST ${P}/jobs/701/retry`, { status: 201, body: retriedJob }],
        ],
        {
          operationId: 'op-checks-rerun',
          op: 'checks.rerun',
          ref: PR_REF,
          revision: SHA,
          units: [
            {
              unit: { kind: 'check', id: '701', name: 'test / unit' },
              rerun: { id: '40:unit', attempt: 1 },
            },
          ],
        }
      );
      expect(rerunRes.ok).toBe(true);
      assertEncodedProjectUrls(rerunFake.calls);

      const { response: mergeStateRes, fake: mergeStateFake } = await run(
        [
          [`GET ${P}/merge_requests/12`, { body: mr() }],
          [`GET ${P}/repository/branches/main`, { body: { name: 'main', commit: { id: BASE_SHA } } }],
          [`GET ${P}/repository/compare`, { body: { commits: [], diffs: [] } }],
        ],
        {
          operationId: 'op-merge-state',
          op: 'pr.merge-state',
          ref: PR_REF,
        }
      );
      expect(mergeStateRes.ok).toBe(true);
      assertEncodedProjectUrls(mergeStateFake.calls);

      const merged = mr({ state: 'merged', merge_commit_sha: 'c'.repeat(40) });
      const { response: mergeRes, fake: mergeFake } = await run(
        [
          [`GET ${P}/merge_requests/12`, [{ body: mr() }, { body: merged }]],
          [
            `GET ${P}`,
            { body: { id: 500, path_with_namespace: NESTED.path, squash_option: 'default_off' } },
          ],
          [`PUT ${P}/merge_requests/12/merge`, { body: merged }],
        ],
        {
          operationId: 'op-pr-merge',
          op: 'pr.merge',
          ref: PR_REF,
          method: 'merge',
          conditions: { head: SHA },
        }
      );
      expect(mergeRes.ok).toBe(true);
      assertEncodedProjectUrls(mergeFake.calls);
    });
  });

  describe('workitem.* operations keep nested paths URL-encoded', () => {
    test('create, view, edit-body, labels, comment.upsert, comments, list, search, close', async () => {
      const opened = issue();
      const edited = issue({ description: 'Updated body' });
      const labeled = issue({ labels: ['factory', 'ready'] });
      const closed = issue({ state: 'closed' });
      const note = {
        id: 301,
        body: `${MARKER}\nSynced`,
        author: AUTHOR,
        created_at: '2026-12-13T10:10:00.000Z',
        updated_at: '2026-12-13T10:10:00.000Z',
        system: false,
      };

      const { response: createRes, fake: createFake } = await run(
        [
          [`GET ${P}/issues`, { body: [] }],
          [`POST ${P}/issues`, { status: 201, body: opened }],
          [`GET ${P}/issues/7`, { body: opened }],
        ],
        {
          operationId: 'op-wi-create',
          op: 'workitem.create',
          repo: NESTED,
          title: 'Nested issue',
          body: `${MARKER}\nDetails`,
          marker: MARKER,
          labels: ['factory'],
        }
      );
      expect(createRes.ok).toBe(true);
      assertEncodedProjectUrls(createFake.calls);

      const { response: viewRes, fake: viewFake } = await run(
        [[`GET ${P}/issues/7`, { body: opened }]],
        {
          operationId: 'op-wi-view',
          op: 'workitem.view',
          ref: ISSUE_REF,
        }
      );
      expect(viewRes.ok).toBe(true);
      assertEncodedProjectUrls(viewFake.calls);

      const { response: editRes, fake: editFake } = await run(
        [
          [`GET ${P}/issues/7`, [{ body: opened }, { body: edited }]],
          [`PUT ${P}/issues/7`, { body: edited }],
        ],
        {
          operationId: 'op-wi-edit',
          op: 'workitem.edit-body',
          ref: ISSUE_REF,
          body: 'Updated body',
        }
      );
      expect(editRes.ok).toBe(true);
      assertEncodedProjectUrls(editFake.calls);

      const { response: labelRes, fake: labelFake } = await run(
        [
          [`GET ${P}/issues/7`, [{ body: opened }, { body: labeled }]],
          [`GET ${P}/labels`, { body: [{ name: 'ready', color: '#00ff00', description: '' }] }],
          [`PUT ${P}/issues/7`, { body: labeled }],
        ],
        {
          operationId: 'op-wi-label-add',
          op: 'workitem.label.add',
          subject: ISSUE_SUBJECT,
          name: 'ready',
        }
      );
      expect(labelRes.ok).toBe(true);
      assertEncodedProjectUrls(labelFake.calls);

      const { response: upsertRes, fake: upsertFake } = await run(
        [
          [`GET ${P}/issues/7`, { body: opened }],
          [`GET ${P}/issues/7/notes`, { body: [] }],
          [`POST ${P}/issues/7/notes`, { status: 201, body: note }],
          [`GET ${P}/issues/7/notes/301`, { body: note }],
        ],
        {
          operationId: 'op-wi-comment',
          op: 'workitem.comment.upsert',
          subject: ISSUE_SUBJECT,
          marker: MARKER,
          body: `${MARKER}\nSynced`,
        }
      );
      expect(upsertRes.ok).toBe(true);
      assertEncodedProjectUrls(upsertFake.calls);

      const { response: commentsRes, fake: commentsFake } = await run(
        [
          [`GET ${P}/issues/7`, { body: opened }],
          [`GET ${P}/issues/7/notes`, { body: [note] }],
        ],
        {
          operationId: 'op-wi-comments',
          op: 'workitem.comments',
          subject: ISSUE_SUBJECT,
        }
      );
      expect(commentsRes.ok).toBe(true);
      assertEncodedProjectUrls(commentsFake.calls);

      const { response: listRes, fake: listFake } = await run(
        [
          [`GET ${P}/issues`, { body: [opened] }],
          [`GET ${P}/merge_requests`, { body: [] }],
        ],
        {
          operationId: 'op-wi-list',
          op: 'workitem.list',
          repo: NESTED,
          label: 'factory',
        }
      );
      expect(listRes.ok).toBe(true);
      assertEncodedProjectUrls(listFake.calls);

      const { response: searchRes, fake: searchFake } = await run(
        [
          [`GET ${P}/issues`, { body: [opened] }],
          [`GET ${P}/merge_requests`, { body: [] }],
        ],
        {
          operationId: 'op-wi-search',
          op: 'workitem.search',
          repo: NESTED,
          text: 'Nested',
        }
      );
      expect(searchRes.ok).toBe(true);
      assertEncodedProjectUrls(searchFake.calls);

      const { response: closeRes, fake: closeFake } = await run(
        [
          [`GET ${P}/issues/7`, [{ body: opened }, { body: closed }]],
          [`PUT ${P}/issues/7`, { body: closed }],
        ],
        {
          operationId: 'op-wi-close',
          op: 'workitem.close',
          ref: ISSUE_REF,
          reason: 'completed',
        }
      );
      expect(closeRes.ok).toBe(true);
      assertEncodedProjectUrls(closeFake.calls);
    });
  });

  describe('explicit :443 hostClaim preservation across operations', () => {
    test('pr.view and workitem.view accept hostClaim: true on :443 and preserve it in results', async () => {
      const { response: prRes, fake: prFake } = await run(
        [[`GET ${P}/merge_requests/12`, { body: mr() }]],
        {
          operationId: 'op-443-pr',
          op: 'pr.view',
          selector: { kind: 'number', ref: { repo: NESTED_443, number: 12 } },
        }
      );
      expect(prRes.ok).toBe(true);
      if (prRes.ok && prRes.result.op === 'pr.view') {
        expect(prRes.result.value?.pr.repo).toEqual(NESTED_443);
        expect(prRes.result.value?.pr.head_repo).toEqual(NESTED_443);
      }
      assertEncodedProjectUrls(prFake.calls);

      const { response: wiRes, fake: wiFake } = await run(
        [[`GET ${P}/issues/7`, { body: issue() }]],
        {
          operationId: 'op-443-wi',
          op: 'workitem.view',
          ref: { repo: NESTED_443, number: 7 },
        }
      );
      expect(wiRes.ok).toBe(true);
      if (wiRes.ok && wiRes.result.op === 'workitem.view') {
        expect(wiRes.result.value.ref.repo).toEqual(NESTED_443);
      }
      assertEncodedProjectUrls(wiFake.calls);
    });
  });

  describe('host allowlist enforcement (E2-01 F-03)', () => {
    test('read against an unclaimed host fails with invalid_request and zero network calls', async () => {
      const { response, fake } = await run([], {
        operationId: 'op-f03-read',
        op: 'pr.view',
        selector: {
          kind: 'number',
          ref: { repo: { host: 'attacker.example', path: 'invokeinc/ai_solutions/factory' }, number: 1 },
        },
      });
      expect(response).toMatchObject({
        ok: false,
        error: { kind: 'invalid_request' },
      });
      expect(fake.calls).toHaveLength(0);
    });

    test('mutation against an unclaimed host is definitively refused with zero network calls', async () => {
      const { response, fake } = await run([], {
        operationId: 'op-f03-write',
        op: 'workitem.close',
        ref: {
          repo: { host: 'attacker.example', path: 'invokeinc/ai_solutions/factory' },
          number: 7,
        },
        reason: 'completed',
      });
      expect(response).toMatchObject({
        ok: false,
        error: { kind: 'invalid_request' },
        mutation: { outcome: 'refused' },
      });
      expect(fake.calls).toHaveLength(0);
    });

    test('when --api-origin is configured, gitlab.com is refused with zero network calls', async () => {
      configureApiOrigin('https://gitlab.internal.example');
      const { response, fake } = await run(
        [],
        {
          operationId: 'op-f03-origin',
          op: 'workitem.view',
          ref: ISSUE_REF,
        },
        'gitlab.internal.example'
      );
      expect(response).toMatchObject({
        ok: false,
        error: { kind: 'invalid_request' },
      });
      expect(fake.calls).toHaveLength(0);
    });
  });
});
