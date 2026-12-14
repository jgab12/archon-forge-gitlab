# archon-forge-gitlab

A [forge plugin](https://archon.diy/guides/publishing-plugins/) that lets
[Archon](https://github.com/coleam00/Archon) workflows work on **GitLab**: gitlab.com and
self-managed instances. Workflows, scripts and the SDLC pack reach it through `archon forge <op>`,
exactly as they reach GitHub through Archon's GitHub plugin.

It implements every operation of Archon's forge contract (protocol 1, Archon v0.18.0), against
the GitLab REST v4 API:

| Area | Operations |
| --- | --- |
| Resolve | `resolve` (git remotes and MR/issue web URLs, nested groups, SSH and HTTPS) |
| Merge requests | `pr.view` (by number, or by head branch, open or any state), `pr.create`, `pr.edit-body`, `pr.ready`, `pr.draft`, `pr.close`, `pr.merge` (pinned to the approved head), `pr.merge-state`, `pr.files` |
| Reviews | `pr.reviews` (approvals, reviewer states, review notes), `pr.threads` (resolvable discussions), `pr.thread.reply`, `pr.thread.resolve`, `pr.review.submit` (summary plus inline comments, published as one review) |
| Pipelines | `checks.state`, `checks.commit`, `checks.logs` (job traces), `checks.rerun` (job retry) |
| Issues | `workitem.view`, `workitem.list`, `workitem.search`, `workitem.opened`, `workitem.create` (marker-idempotent), `workitem.edit-body`, `workitem.close`, `workitem.comments`, `workitem.label.added` |
| Labels and people | `workitem.labels.set`, `workitem.label.add`, `workitem.label.remove`, `repo.labels.list`, `repo.label.ensure`, `workitem.assignee.add`, `workitem.assignee.remove`, `actor.self` |
| Comments and files | `comment.upsert`, `workitem.comment.upsert` (one marked note, edited in place), `repo.file`, `attachment.put` (project uploads), `repo.overview` |

Every write follows the contract: at most one change, then a read-back, and exactly one reported
outcome (`applied`, `refused`, `verification_failed` or `outcome_unknown`).

## Install

```sh
archon plugin add DIY-Smart-Code/archon-forge-gitlab
```

This downloads the release binary for your platform, checks it against the release's
`checksums.txt`, and records it under `ARCHON_HOME/plugins/`. Pin a version with `@v0.1.0`.
Update with `archon plugin update DIY-Smart-Code/archon-forge-gitlab`. Restart a running Archon
server afterwards.

Installing runs code from this repository as your OS user. The checksum proves the download is
intact, not who published it.

## Configure

Create a GitLab access token with the **`api`** scope. A personal, project or group access token
works. Then put it in Archon's env file (`~/.archon/.env`, or `ARCHON_HOME/.env`):

```sh
GITLAB_TOKEN=glpat-...
```

The plugin also reads `GITLAB_ACCESS_TOKEN`. Check access before a run spends anything:

```sh
archon forge check --json --data '{"repo":{"host":"gitlab.com","path":"group/project"},"operations":["pr.view","pr.create","pr.merge"]}'
```

### Self-managed GitLab

The installed plugin claims `gitlab.com`. For your own instance, add a host mapping in
`~/.archon/config.yaml` that runs the same binary with `--api-origin`:

```yaml
forge:
  hosts:
    gitlab.example.com:                # the host exactly as your git remotes name it (host[:port])
      plugin: gitlab-gitlab-example-com
      command: /home/me/.archon/plugins/archon-forge-gitlab   # absolute path; .exe on Windows
      args: ["--api-origin=https://gitlab.example.com"]
      token_env: GITLAB_EXAMPLE_TOKEN  # optional; defaults to GITLAB_TOKEN / GITLAB_ACCESS_TOKEN
```

- `--api-origin` is where GitLab is served. It may be plain HTTP
  (`http://192.168.1.49`) or sit under a relative URL root
  (`https://example.com/gitlab`). The API is then `<origin>/api/v4`.
- With `--api-origin`, the binary acts as a separate plugin for that one instance. It is named
  `gitlab-<host>` (lowercase, every run of other characters turned into `-`, so
  `192.168.1.49` becomes `gitlab-192-168-1-49`) and claims only that host, so `plugin:` must
  use that name. Archon refuses two plugins with the same name or host. That is why the plain
  install (for gitlab.com) and any number of mapped instances can run side by side.
- `archon forge check --json --data '{"host":"gitlab.example.com","operations":["pr.view"]}'`
  shows which plugin serves the host and whether the token resolves.

Archon passes no API address to non-GitHub plugins. That is why the origin travels as an
argument from your own config, never from repository config.

## How GitLab maps onto the contract

- **Numbers:** a pull request is a merge request, numbered by its `iid`. An issue is an issue,
  also by `iid`. GitLab numbers the two independently, so the operation or subject kind decides
  which one a number means. `workitem.view` reads issues; read an MR with `pr.view`.
- **Drafts:** draft state is GitLab's `Draft:` title prefix. `pr.ready` and `pr.draft` edit the
  title with `lock_version`, so a concurrent title edit is refused rather than overwritten.
- **Merges:** `pr.merge` passes the approved head as GitLab's `sha` parameter, so GitLab refuses
  the merge if the head moved. Only the `head` condition is enforced; `base` and `tree` are
  refused before writing. `squash` maps to GitLab's `squash` flag. The project's merge method
  (merge commit, semi-linear, fast-forward) still applies. When GitLab reports `user.can_merge:
  false` (e.g., a Developer token targeting a Maintainers-only protected branch such as `main`)
  or `detailed_merge_status: "not_approved"` (missing required approvals), `pr.merge` refuses
  before writing (`outcome: "refused"`); an HTTP `401`/`403`/`405`/`406`/`422` refusal from
  `PUT …/merge` also maps cleanly to `refused` (never `verification_failed`), with HTTP `401`
  clarified as a protected-branch/merge-role refusal rather than an expired credential.
- **Merge trains:** Factory projects must not use GitLab merge trains. `pr.merge` requires an
  immediate merge with read-back proof of the landed commit, whereas merge trains run asynchronous
  multi-MR pipelines (and direct `PUT …/merge` without `auto_merge` either bypasses an active train
  and restarts other cars' pipelines, or returns `405` when merge-train enforcement is enabled).
  `pr.merge` therefore refuses before writing if the project reports `merge_trains_enabled: true`
  or the merge request is already queued (`merge_when_pipeline_succeeds: true`). If GitLab ever
  queues the merge asynchronously anyway (HTTP `200` with `state: "opened"` and
  `merge_when_pipeline_succeeds: true`), `pr.merge` never claims `applied` — it reports
  `verification_failed` with the observed open MR and a `leaveBehind` note so callers reconcile
  via a follow-up read (`pr.view` or `pr.merge`).
- **Checks:** a check is a pipeline job, named `<stage> / <job>`. External commit statuses are
  reported too. `allow_failure` jobs don't gate. For a merge request at its current head,
  `checks.state` evaluates GitLab's gating `head_pipeline` (branch, detached MR
  `refs/merge-requests/:iid/head`, or merged-results `refs/merge-requests/:iid/merge`) so
  non-gating branch pipelines, superseded MR pipelines, or other MRs sharing the commit cannot
  disagree with GitLab's merge gate; `checks.commit` at an MR head SHA also discovers
  merged-results pipelines when no pipeline ran directly on that SHA. Under *Pipelines must
  succeed*, a `skipped` pipeline is reported as blocking (`red`) unless
  `allow_merge_on_skipped_pipeline` is enabled. Pipelines that ran in a fork project are not
  read, because their jobs can't be addressed under the target project.
- **Reviews:** `pr.review.submit` posts a summary note, or draft notes plus a bulk publish when
  there are inline comments. GitLab approvals and reviewer states (`requested_changes`,
  `reviewed`) show up in `pr.reviews`.
- **Close reasons:** GitLab issues have no native close reason. `workitem.close` with
  `completed` closes the issue (stripping `not-planned` if a reopened issue still carried it).
  `not_planned` ensures the `not-planned` label exists on the project (creating it with
  `repo.label.ensure` semantics if missing, leaving any existing operator label untouched),
  closes the issue with that label, and reads both back. `duplicate` is accepted only for an
  issue GitLab already shows as closed as a duplicate, because GitLab marks a duplicate only
  against its original issue, which the close request does not carry.

## Develop

Needs [Bun](https://bun.sh) 1.3 or newer.

```sh
bun install
bun run type-check
bun run test                               # offline, against a scripted fake GitLab
bun run scripts/live-read-smoke.ts         # every read against a real public gitlab.com project
bun run build                              # dist/archon-forge-gitlab-<os>-<arch>[.exe]
```

The live read smoke test never writes. Without `GITLAB_TOKEN` it calls anonymously, and
gitlab.com then refuses the endpoints that need a signed-in user (notes, discussions, labels,
job logs). Set the token to cover them.

`scripts/live-write-smoke.ts` runs every write, plus the reads that verify them, against a
project you name, and **it writes**. Use a test project. It works on fresh `archon-smoke-*`
branches and merges into a scratch branch, never the default branch:

```sh
GITLAB_TOKEN=... bun run scripts/live-write-smoke.ts <host> <group/project> [--api-origin=<url>]
```

To try a local build with Archon, copy the binary into `ARCHON_HOME/plugins/` as
`archon-forge-gitlab` (`.exe` on Windows).

### The vendored contract

Archon's `@archon/forge` contract and `@archon/paths` are not on npm, so they are copied into
`vendor/` at the Archon commit pinned in `archon-contract.json`. `bun run vendor:check`, run in
CI, fails when the copy differs from the pin. To move to a newer Archon, update the pin and run
`bun run vendor`. See `vendor/VENDORED.md`.

### Releases

Push a `v*` tag. CI builds binaries for linux, darwin (x64 and arm64) and windows x64, writes
`checksums.txt`, and attaches them to the GitHub release that `archon plugin add` installs from.

## Credits

The forge contract under `vendor/` is Archon's, MIT, Copyright (c) Cole Medin. The module layout
follows Archon's GitHub plugin and the community
[archon-forge-forgejo](https://github.com/KIntegrated/archon-forge-forgejo) plugin.

## License

MIT
