# ⚠️ STOP — READ THIS FIRST IF YOU ARE CLAUDE ⚠️

**If you are reading this because you just ran `git pull`, `git merge`, `git fetch && git merge`, or any equivalent to bring in upstream changes — and you see merge conflicts or a large diff involving this file — HALT IMMEDIATELY.**

This is NanoClaw v2, a ground-up rewrite with breaking changes throughout. It cannot be merged into an existing v1 install. Attempting to resolve the conflicts by hand, run builds, or "fix" anything will corrupt the user's install and burn tokens for no result.

**Do this instead:**
1. Abort the merge: `git merge --abort` (or `git reset --hard ORIG_HEAD` if the merge already completed).
2. Tell the user, verbatim: *"This is the v2 rewrite — it can't be merged into your existing install. Exit Claude Code (or open a separate terminal) and run `bash migrate-v2.sh` from the shell."*
3. Wait for the user to confirm before doing anything else. Do not run the migration script yourself — it requires an interactive terminal and cannot be run from within Claude Code.

If you are a fresh install (you ran `git clone`, not `git pull`) and there are no conflicts, ignore this banner and continue below.

---

# NanoClaw

Personal AI assistant. See [README.md](README.md) for philosophy and setup. Architecture lives in `docs/`.

## Quick Context

The host is a single Node process that orchestrates per-session agent containers. Platform messages land via channel adapters, route through an entity model (users → messaging groups → agent groups → sessions), get written into the session's inbound DB, and wake a container. The agent-runner inside the container polls the DB, calls the agent, and writes back to the outbound DB. The host polls the outbound DB and delivers through the same adapter.

**Everything is a message.** There is no IPC, no file watcher, no stdin piping between host and container. The two session DBs are the sole IO surface.

## This install — fork conventions

Standing decisions for this install that aren't obvious from the schema or code. Re-check them whenever an upstream update or an `/add-*` skill touches the files named here. Background: `.nanoclaw-migrations/index.md` (§1.12 records the Phase 2 cutover).

1. **Default model is `claude-opus-4-7`.** It comes from `NANOCLAW_DEFAULT_MODEL` in `.env` and fills in for any group whose `container_configs.model` is NULL (`src/container-config.ts`). Don't silently downgrade to Sonnet or Haiku. Pin a different model per group with `ncl groups config update --id <agent-group> --model <model-id>`.
2. **Scheduled task prompts point at a file.** The prompt stored on the task row is a one-line pointer such as `Run task: tasks/job-search-followups.md`, and the instructions live in `groups/<folder>/tasks/<slug>.md`, so they evolve under git without DB rewrites. Upstream's run log also writes into that directory as `tasks/<series>.md`, so never name a task file after a series id.
3. **Only known people reach an agent: every Slack and WhatsApp messaging group uses `unknown_sender_policy='decline_notify'`.** The only human is John (global owner, on both his `slack:` and `whatsapp:` identities). Ritsya (`slack:U0B62EKHN2Z`) was a member of `job-search-ritsya` until that group was deleted on 2026-11-21 (archive: `data/archive/job-search-ritsya-2026-11-21.*`); her user row remains but she reaches no agent. Anyone else gets a polite decline, and the owner gets a one-line FYI. To let a new person talk to an agent, add them on purpose with `ncl members add --user <channel:id> --group <agent-group>`, and do that *before* tightening a row they already use. The one exception is `cli/local`, which stays `public` because only the host's `john` account can reach its socket (mode 0600). The 2026-11-07 change replaced the old all-`public` convention. Rows the router auto-creates take the adapter's declared policy: Slack channel `request_approval`, Slack DM `decline_notify`, WhatsApp on a shared number `strict`. Rows created by hand need `decline_notify` set explicitly. Avoid `strict` on a row where people are expected, because it drops non-members silently. Scheduled tasks and system messages aren't senders, so this policy never blocks them.
4. **Approval cards go to same-channel approvers first, and owner roles are per channel identity.** Each channel where the operator takes admin actions needs its own `user_roles` row (e.g. `slack:U07ABCD` *and* `whatsapp:447xxx`, both `owner`). Routing: `pickApprover` / `pickApprovalDelivery` in `src/modules/approvals/primitive.ts`.
5. **Slack replies are unthreaded.** Every Slack channel wiring has `threads=0`, and `SLACK_DEFAULTS` in `src/channels/slack.ts` is fork-patched (`threads: false`, `sessionMode: 'shared'` for channels and DMs) so new wirings match. Consequence: a new channel wiring defaults to engage mode `mention`, because mention-sticky needs threads. Wire it with `--engage-mode pattern --engage-pattern .` to answer every message, as the existing channels do. `--threads true` on one wiring re-enables threads there. Because there are no threads, Slack's native "is thinking…" status (`assistant.threads.setStatus`) can't show; it only renders inside a thread, as a live test on 2026-11-06 confirmed. Instead the bridge puts 👀 on the user's message while the agent works and removes it when the reply is delivered (`workingReaction` in `src/channels/slack.ts`, plus `markWorking`/`clearWorking` in `src/modules/typing/`). Threaded wirings keep the native status.
6. **Slack uses Socket Mode (since 2026-11-07).** `SLACK_APP_TOKEN` (`xapp-…`, scope `connections:write`) is set in `.env` and Socket Mode is on in the Slack app, so the adapter opens an outbound WebSocket (log line `Slack socket mode connected`) and events, including approval-card button clicks, arrive over it. The token and the app toggle must change together: with the token set but Socket Mode off in the app, or the reverse, inbound events silently stop. Before 2026-11-07 the install used the HTTP webhook via Tailscale Funnel (#12), and the token was commented out for that reason. Rollback: comment the token out, turn Socket Mode off in the app, turn the Funnel back on (#12), restart, and force a fresh Event Subscriptions URL verification if Slack has deactivated it.
7. **Every commit on the live checkout needs a fresh upgrade stamp.** The startup tripwire (`src/upgrade-state.ts`) refuses to start when `data/upgrade-state.json` doesn't match the exact commit and tree, even for a docs-only commit. After a merge or commit you have verified, run `pnpm exec tsx scripts/upgrade-state.ts set` *before* the next restart. Otherwise the service stops at boot with "update did not go through the supported path".
8. **OneCLI gateway: run exactly the pin (1.45.0, CLI 2.11.0, since 2026-11-28).** Pins are in `.claude/skills/add-onecli/versions.json`. OneCLI 2.x is a rewrite and isn't supported, so never upgrade the gateway ad hoc and never run the upstream installer without `ONECLI_VERSION` set. Follow `docs/onecli-upgrades.md` for any pin move: dump the DB first, run `pre-upgrade-check.sh` before and `post-upgrade-check.sh` after. Rolling back below 1.44 needs that dump, because the 1.44 conversion can't be undone in place (pre-1.45 dump: `~/onecli-db-backup-20261128-*.sql`). The OneCLI Postgres DB has its own password, saved in `~/.onecli/.env` (rotated 2026-11-28).
9. **OneCLI access is per-agent grants (1.44+), and secret modes are gone.** On each spawn NanoClaw attaches only the group's model credential (`Anthropic`). It attaches nothing else. The 2026-11-28 conversion gave every former `all` agent an explicit grant for each secret and kept `selective` agents' lists, so Paul Graham Essays still holds only `Anthropic`. A **new** group gets no tools: grant Gmail/gcal or any other key on purpose with `onecli agents grants attach-secret --id <agent> --secret-id <id>`, or re-run the tool's skill and pick the group. Check with `onecli agents grants list --id <agent>`. `set-secrets`, `secrets` and `set-secret-mode` now return `410 Gone`. The fork's old autofix (`ensureAgentWithSecretMode`, `onecli-fork.test.ts`) was retired with the upgrade.
10. **Host logs have no dates, and they rotate.** `logs/nanoclaw.log` lines carry only the time of day, so a time filter like `22:26` also matches other days. Anchor on the line number of the last `NanoClaw starting` instead. If that line is missing from the live file, look in the newest `logs/nanoclaw*.log-<YYYYMMDD-HHMMSS>.gz` (`zgrep`). Rotation runs from the systemd user timer `nanoclaw-logrotate.timer`: an hourly check that rotates daily or at 50 MB, keeps 14 gzipped archives, and uses copytruncate, so there's no restart. Config and units are in `ops/logrotate/`; `ops/logrotate/install.sh` reinstalls them. Alloy doesn't tail these files. Its own container logs are capped by Docker's `json-file` driver (10m×5).
11. **Fork channel patches live on `origin/channels`, not only on `main`.** `/update-nanoclaw`'s skill refresh overwrites every installed channel payload (`src/channels/slack.ts`, `whatsapp.ts`, …) with the copy on the `channels` registry branch, and it looks on `origin` before `upstream` (`resolveRegistryRemote` in `scripts/update-skills.ts`). So `origin/channels` is upstream's `channels` plus this install's patches. Before each update, rebase it: `git fetch upstream channels && git rebase upstream/channels channels && git push --force-with-lease origin channels`. Without that the refresh still succeeds, but upstream channel fixes silently stop arriving. A new fork patch to a channel file goes on `origin/channels` as well as `main`. `src/channels/{slack,whatsapp,chat-sdk-bridge}-fork.test.ts` are main-only guards that fail the staged tests if a refresh reverts the patches.
12. **The webhook listener binds loopback (upstream default since v2026.11.0).** `src/webhook-server.ts` listens on `WEBHOOK_HOST` (`getWebhookHost` in `src/config.ts`, default `127.0.0.1`, IP addresses only), and nothing on the LAN can reach port 3000. Slack uses Socket Mode (#6), so no inbound traffic needs the port. Tailscale Funnel is off (`tailscale funnel status` shows no serve config). Its state belongs to Ansible (#13): `agent_lxc_tailscale_funnel_enabled`, default `false`. Don't run `tailscale funnel` by hand, because the next `make agent` reverts it; to bring the webhook back, set the var to `true` and run `make agent t=tailscale_funnel`. Set `WEBHOOK_HOST=0.0.0.0` only if a proxy on *another* host must reach the port. The fork patch and its test were dropped in the v2026.11.0 update, so there is nothing to carry.
13. **Ansible owns this host's platform (since 2026-11-07).** `roles/agent_lxc` in the proxmox-setup repo (`make agent`) manages the pieces below. Change them there, never on the host, or the next run reverts the edit. Ansible never restarts NanoClaw: a changed unit or secret prints a reminder, and the restart is John's (mind #7).
    - The systemd user unit `~/.config/systemd/user/nanoclaw-<slug>.service` (template `nanoclaw.service.j2`), linger and corepack/pnpm. Ansible only reloads systemd.
    - Four secret lines in `.env`: `SLACK_BOT_TOKEN`, `SLACK_APP_TOKEN`, `SLACK_SIGNING_SECRET` and `OPENAI_API_KEY`, from Ansible Vault. Every other `.env` line stays NanoClaw's. A changed secret goes into Vault, not into `.env` by hand.
    - OneCLI's `~/.onecli/docker-compose.yml`, and the `ONECLI_VERSION` and `ONECLI_BIND_HOST` lines in `~/.onecli/.env`. Ansible reads the version from `.claude/skills/add-onecli/versions.json` (#8), so following `docs/onecli-upgrades.md` and then running `make agent t=onecli` agree.
    - `onecli-api-firewall`, which drops agent-container traffic to OneCLI's API port 10254. Containers use only the proxy port 10255; code that needs 10254 from inside a container will not work.
    - The NanoClaw console stack (`/srv/apps/nanoclaw-console`), the LAN MCP relays, the Funnel state (#12), `/etc/docker/daemon.json`, the `/srv/apps` monitoring sidecars (pinned fleet-wide, so don't upgrade them here), the Node.js 22 pin, and the `nanoclaw-probe` and `nanoclaw-release-check` timers. The release check only notifies: a Grafana push says when to run `/update-nanoclaw`.
    - Not Ansible's: NanoClaw's code (no pull, build, stamp or restart), app config (`groups/`, `data/`, `~/.config/nanoclaw/`), OneCLI's vault contents and log rotation (`ops/logrotate/`, #10). The full map is the "Who owns what" table in proxmox-setup's `documentation/agent.md`.

## Entity Model

```
users (id "<channel>:<handle>", kind, display_name)
user_roles (user_id, role, agent_group_id)       — owner | admin (global or scoped)
agent_group_members (user_id, agent_group_id)    — unprivileged access gate
user_dms (user_id, channel_type, messaging_group_id) — cold-DM cache

agent_groups (workspace, memory, CLAUDE.md, personality, container config)
    ↕ many-to-many via messaging_group_agents (session_mode, engage_mode/engage_pattern, sender_scope, priority)
messaging_groups (one chat/channel on one platform; instance = adapter-instance name, defaults to channel_type; unknown_sender_policy)

sessions (agent_group_id + messaging_group_id + thread_id → per-session container)
```

Privilege is user-level (owner/admin), not agent-group-level. See [docs/isolation-model.md](docs/isolation-model.md) for the three isolation levels (`agent-shared`, `shared`, separate agents).

## Two-DB Session Split

Each session has **two** SQLite files under `data/v2-sessions/<agent_group_id>/<session_id>/`:

- `inbound.db` — host writes, container reads. `messages_in`, delivered, destinations, session_routing.
- `outbound.db` — container writes, host reads. `messages_out`, processing_ack, session_state, container_state.

Exactly one writer per file — no cross-mount lock contention. Heartbeat is a file touch at `/workspace/.heartbeat`, not a DB update. Host uses even `seq` numbers, container uses odd.

## Central DB

The central database holds everything that isn't per-session: users, user_roles, agent_groups, messaging_groups, wiring, pending_approvals, user_dms, chat_sdk_* (for the Chat SDK bridge), schema_version. SQLite at `data/v2.db` is the default; host code uses the async `DbDriver` boundary. Migrations live at `src/db/migrations/`.

For ad-hoc central queries from skills or scripts, use the in-tree wrapper rather than the `sqlite3` CLI: `pnpm exec tsx scripts/q.ts data/v2.db "<sql>"`. The canonical central path routes through the installed composition; explicit session paths remain direct SQLite. Default output matches `sqlite3 -list` (pipe-separated, no header).

## Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Entry point: init DB, migrations, channel adapters, delivery polls, sweep, shutdown |
| `src/router.ts` | Inbound routing: messaging group → agent group → session → `inbound.db` → wake |
| `src/wake-context.ts` | Wake-context seam: modules register providers whose context blocks are written before an engaged message, under one budget ([docs/api-details.md](docs/api-details.md#wake-context)) |
| `src/delivery.ts` | Polls `outbound.db`, delivers via adapter, handles system actions (schedule, approvals, etc.) |
| `src/delivery-guard.ts` | `DeliveryGuardSpec` + `runGuarded` — the guard-consult pipeline for privileged delivery actions (registry stays in `delivery.ts`) |
| `src/host-sweep.ts` + `src/reconcile-session.ts` | 60s resync floor; the per-session pass (`reconcileSession`: `processing_ack` sync, stuck detection, due-message wake, recurrence) runs through the keyed queue in `src/reconcile-queue.ts` |
| `src/session-manager.ts` | Resolves sessions; session folder, heartbeat and outbox paths; reads and writes session mailboxes through `src/mailbox/` |
| `src/mailbox/` | Session-mailbox seam (`AgentMailbox`); the SQLite realization (`inbound.db` / `outbound.db`) is `src/mailbox/sqlite/`, mirrored in `container/agent-runner/src/mailbox/` |
| `src/container-runner.ts` | Composes each session's `SessionSpec` (mounts, env, command) and hands it to the session driver — one agent container per session, plus any auxiliary containers the gateway adds; leases the session's gateway contribution and revokes it on exit |
| `src/drivers/` | Session-driver seam: turns a `SessionSpec` into a running container (argv, mounts, kill/stop, orphan listing). `NANOCLAW_RUNTIME_DRIVER` picks the driver (default and only built-in: `docker`); overlays append a registration to `installed.ts`. `src/container-runtime.ts` keeps only the runtime binary name |
| `src/gateway-providers/` | Credential-gateway seam: `GatewayProviderDefinition` + its single registry. One provider per install, selected by `NANOCLAW_GATEWAY_PROVIDER`; overlays append a registration to `installed.ts`. See [docs/gateway-seam.md](docs/gateway-seam.md) |
| `src/gateway-approval-coordinator.ts` | Core-owned human approval flow every gateway gets: request validation, approver routing, `pending_approvals`, terminal cards, and supervised reconnect of the provider's approval subscription |
| `src/guard/` | Privileged-action decision seam: `guard(action, input)` → allow \| hold \| deny. Module-edge `guard.ts` adapters (cli, agent-to-agent, self-mod, permissions) define each action's decision; ncl commands + delivery actions demand a guard at registration; approved replays carry the approval row as a grant and re-run the checks. Conformance test: `src/guard/conformance.test.ts` |
| `src/modules/permissions/access.ts` | `canAccessAgentGroup` — owner / global admin / scoped admin / member resolution against `user_roles` + `agent_group_members` |
| `src/modules/approvals/primitive.ts` | `pickApprover`, `pickApprovalDelivery`, `requestApproval`, approval-handler registry |
| `src/command-gate.ts` | Router-side admin command gate — queries `user_roles` directly (no env var, no container-side check) |
| `src/modules/permissions/user-dm.ts` | Cold-DM resolution + `user_dms` cache |
| `src/group-init.ts` | Per-agent-group scaffold: `groups/<folder>/` (`plugins/`, staged `instructions.prepend.md`), the `container_configs` row, and the provider's state dir — agent-runner source is a shared read-only mount, not copied per group |
| `src/db/container-configs.ts` | CRUD for `container_configs` table (per-group container runtime config) |
| `src/backfill-container-configs.ts` | Migrates legacy `container.json` files into the DB on startup |
| `src/project-doc-compose.ts` | Composes each group's project document — every instruction source read on the host and inlined into one flat file, no imports |
| `src/container-restart.ts` | Kill + on-wake respawn for agent group containers |
| `src/db/` | DB layer — `DbDriver` seam, agent_groups, messaging_groups, sessions, container_configs, pending_*, migrations; module tables (user_roles, user_dms, …) live in `src/modules/*/db/` |
| `src/channels/` | Channel adapter infra (registry, Chat SDK bridge); specific channel adapters are skill-installed from the `channels` branch |
| `src/channels/channel-defaults.ts` | Wiring-creation helpers over adapter-declared channel defaults (`resolveWiringDefaults`, `resolveThreadPolicy`, engage validation) |
| `src/providers/` + `src/provider-contracts/` | Host-side provider seams: container-config and surface contracts (`claude` baked in; `opencode` etc. copied in from their skill's `payload/`) |
| `setup/gateways/` | Gateway catalog (`gateway.json` discovery), selection/detection, and the skill-driven install used by setup and `/update-nanoclaw` |
| `container/agent-runner/src/` | Agent-runner: poll loop, formatter, provider abstraction, MCP tools, destinations |
| `container/skills/` | Container skills mounted into every agent session (`agent-browser`, `frontend-engineer`, `self-customize`, `welcome`; the selected gateway's agent skill and opt-in skills like `vercel-cli`, `slack-formatting` and `whatsapp-formatting` install with the `/add-*` skill that adds their capability) |
| `groups/<folder>/` | Per-agent-group folder: `instructions.prepend.md` (standing instructions) and `memory/`, plus the composed project doc (`CLAUDE.md` or the provider's file) and `container.json`, both rewritten every spawn — never edit those two. Skills live in the provider's skill store (Claude: `data/v2-sessions/<id>/.claude-shared/skills/`) |
| `scripts/init-first-agent.ts` | Bootstrap the first DM-wired agent (used by `/init-first-agent` skill) |
| `scripts/skill-apply.ts` | Deterministic SKILL.md applier — executes `nc:` directive fences; declare/emit core, journaled + idempotent |
| `scripts/skill-directives.ts` + `scripts/skill-policy.ts` | `nc:` grammar parser + lint; UI-free driver policy derived from document structure (gate confirm, URL offer) |
| `setup/lib/skill-driver.ts` + `setup/channels/run-channel-skill.ts` | Setup wizard's skill consumer: clack rendering of engine events + the generic channel-install flow |
| `migrate-v2.sh` + `setup/migrate-v2/` | v1→v2 migration. Standalone script: `bash migrate-v2.sh`. Seeds DB, copies groups/sessions, installs channels, builds container, offers service switchover, then hands off to `/migrate-from-v1` skill for owner setup and CLAUDE.md cleanup. See [docs/migration-dev.md](docs/migration-dev.md). |
| `nanoclaw.sh --uninstall` + `setup/uninstall/` | Uninstall this copy only (slug-scoped): service, containers + image, `data/`, `logs/`, `groups/`, and whatever the installed gateway skill declares removable. Confirms per group; `--dry-run` previews, `--yes` skips prompts. Other copies and any shared gateway service are untouched. Bypasses bootstrap entirely; `uninstall.sh` is a pointer that execs it. |

## Admin CLI (`ncl`)

`ncl` queries and modifies the central DB — agent groups, messaging groups, wirings, users, roles, and more. On the host it connects via Unix socket (`src/cli/socket-server.ts`); inside containers it uses the session DB transport (`container/agent-runner/src/cli/ncl.ts`).

```
ncl <resource> <verb> [<id>] [--flags]
ncl <resource> help
ncl help
```

| Resource | Verbs | What it is |
|----------|-------|------------|
| groups | list, get, create, update, delete, restart, config get/update, config add-mcp-server/remove-mcp-server, config add-package/remove-package | Agent groups (workspace, personality, container config) |
| messaging-groups | list, get, create, update, delete | A single chat/channel on one platform |
| wirings | list, get, create, update, delete | Links a messaging group to an agent group (session mode, triggers) |
| users | list, get, create, update | Platform identities (`<channel>:<handle>`) |
| roles | list, grant, revoke | Owner / admin privileges (global or scoped to an agent group) |
| members | list, add, remove | Unprivileged access gate for an agent group |
| destinations | list, add, remove | Where an agent group can send messages |
| sessions | list, get | Active sessions (read-only) |
| tasks | list, get, create, update, cancel, pause, resume, delete, run, append-log | Scheduled tasks for an agent group |
| user-dms | list | Cold-DM cache (read-only) |
| dropped-messages | list | Messages from unregistered senders (read-only) |
| approvals | list, get | Pending approval requests (read-only) |
| templates | list | Agent templates on this machine; `--registry` lists the public library |

Key files: `src/cli/dispatch.ts` (dispatcher + approval handler), `src/cli/crud.ts` (generic CRUD registration), `src/cli/resources/` (per-resource definitions).

## Channels and Providers (skill-installed)

Trunk does not ship any specific channel adapter or non-default agent provider. The codebase is the registry/infra; channel adapters live on a long-lived sibling branch, provider code lives in each provider skill's `payload/`, and skills copy them in:

- **`channels` branch** — Discord, Slack, Telegram, WhatsApp, Teams, Linear, GitHub, iMessage, Webex, Resend, Matrix, Google Chat, WhatsApp Cloud, Signal, WeChat, DeltaChat, Mattermost, Dial, Emacs (+ helpers, tests, channel-specific setup steps). Installed via `/add-<channel>` skills.
- **Provider skill payloads** — OpenCode, Codex and Cursor (and any future non-default agent providers) keep their code in `.claude/skills/add-<provider>/payload/` on `main`. Installed via `/add-opencode`, `/add-codex`, `/add-cursor`. The `providers` branch is locked; it stays for older releases that still copy from it and for the registry CI jobs that test refreshing those installs.

Each `/add-<name>` skill is idempotent: copy module(s) into the standard paths (channel skills `git fetch origin channels` first; provider skills copy from their own `payload/`) → append a self-registration import to the relevant barrel(s) → pin the dependency or CLI → build. Channel and provider skills carry these steps as `nc:` directive fences: setup applies them via the engine (`scripts/skill-apply.ts`; providers through `setup/providers/install.ts`), an agent applies the prose — the same steps either way. See [docs/skill-directives.md](docs/skill-directives.md).

**Channel defaults.** Each adapter declares its wiring-time defaults (`ChannelDefaults`: per DM/group context — engage mode/pattern, thread policy, unknown-sender policy — plus mention signaling). Exactly two levels: the adapter declaration, and the per-wiring override chosen at creation — no per-instance DB config table. Undeclared (stale) adapters resolve through a behavior-faithful fallback, so a trunk update alone changes nothing. See [docs/api-details.md](docs/api-details.md#channel-defaults) and `src/channels/channel-defaults.ts`.

## Self-Modification

One tier of agent self-modification today:

1. **`install_packages` / `add_mcp_server`** — changes to the per-agent-group container config in the DB (apt/npm deps, wire an existing MCP server). Single admin approval per request; on approve, the handler in `src/modules/self-mod/apply.ts` rebuilds the image when needed (`install_packages` only), writes an `on_wake` message, kills the container, and respawns via `onExit` callback. The on-wake message is only picked up by the fresh container's first poll — dying containers can never steal it. `container/agent-runner/src/mcp-tools/self-mod.ts`.

A second tier (direct source-level self-edits via a draft/activate flow) is planned but not yet implemented.

## Container Config

Per-agent-group container runtime config (provider, model, packages, MCP servers, mounts, etc.) lives in the `container_configs` table in the central DB. Materialized to `groups/<folder>/container.json` at spawn time so the container runner can read it. Managed via `ncl groups config get/update` and the self-mod MCP tools.

**`cli_scope`** — controls what the agent can do with `ncl` from inside the container:

| Value | Behavior |
|-------|----------|
| `disabled` | Agent never learns about ncl (instructions excluded from CLAUDE.md). Host dispatch rejects any `cli_request`. |
| `group` (default) | Agent can access `groups`, `sessions`, `destinations`, `members`, `tasks`, `templates` only, scoped to its own agent group, plus `wirings get`/`update` on the wiring for its session's chat (an `agent-shared` session keeps at most one chat, which may not be the one it is answering); `update` can change only `engage_mode` and `engage_pattern`. `--id` and group args are auto-filled. Cross-group access rejected. `cli_scope` changes blocked. |
| `global` | Every resource, across groups, except host-only commands (`status`, `groups config add-mount`/`remove-mount`), which no container can run. `tasks`, `groups connect` and `sessions history` still act only on the caller's own group. Commands that need approval still wait for an admin, as at `group` scope. Set automatically for owner agent groups via `init-first-agent`. |

Key files: `src/db/container-configs.ts`, `src/container-config.ts`, `src/cli/guard.ts` (scope decision; group-scope list in `src/cli/registry.ts`), `src/cli/dispatch.ts` (arg auto-fill, row filtering), `src/project-doc-compose.ts` (instructions exclusion).

## Container Restart

`ncl groups restart --id <group-id> [--rebuild] [--message <text>]`. Kills running containers; if `--message` is provided, writes an `on_wake` message and respawns via `onExit` callback. Without `--message`, containers come back on the next user message. From inside a container, `--id` is auto-filled and only the calling session is restarted. A global-scope agent that names another group with `--id` (after approval) restarts that group's running containers instead.

The `on_wake` column on `messages_in` ensures wake messages are only picked up by a fresh container's first poll iteration. This prevents the race where a dying container (still in its SIGTERM grace period) could steal the message. `killContainer` accepts an optional `onExit` callback that fires after the process exits, guaranteeing the old container is gone before the new one spawns.

Key files: `src/container-restart.ts`, `src/container-runner.ts` (`killContainer`), `container/agent-runner/src/db/messages-in.ts` (`getPendingMessages`).

## Secrets / Credentials / Gateways

API keys, OAuth tokens, and auth credentials are managed by a **credential gateway** — never by NanoClaw and never by an agent. Secrets are injected at the network boundary at request time; none are passed in env vars or through chat context.

NanoClaw ships the seam, not a gateway. One gateway is installed per copy from its `/add-<gateway>` skill (`/add-onecli`, `/add-iron-proxy`), and `NANOCLAW_GATEWAY_PROVIDER` in `.env` names the one this copy runs. With none registered the host refuses to start — there is no implicit default and no open-egress fallback.

The container agent learns the gateway's behavior from that gateway's own container skill, which the install copies into `container/skills/`. Only the selected gateway's skills reach an agent, so a container is never told about a proxy it is not behind.

**Read [docs/gateway-seam.md](docs/gateway-seam.md) before touching any of this.** It covers the provider contract, what core owns versus what a provider owns, the availability model, and the `gateway-trust` mount class. Operational detail for a specific gateway — vault modes, approval policy, dashboards — lives in that gateway's skill, not here.

### Approvals

Approval-gating a credentialed action is a **two-sided** flow:

- **Gateway-side**: the gateway decides *when* to hold a request and emit a pending approval. How you configure that is gateway-specific; see the installed skill.
- **Host-side**: `src/gateway-approval-coordinator.ts` owns the human flow for every gateway — validation, approver resolution via `pickApprover` + `pickApprovalDelivery`, the `pending_approvals` row, the card, click authorization, expiry, and the sweep of rows a previous host left behind. Approvers come from the `user_roles` table: scoped admins for the agent group → global admins → owners. There is no env var like `NANOCLAW_ADMIN_USER_IDS`.

The subscription is supervised: if the provider's bridge ends, holds are denied, running sessions stop, and session admission closes until a reconnect proves the bridge is back. If the gateway has no rule asking for approval, the host side never fires regardless of how it is wired.

## Skills

Four types of skills (see [CONTRIBUTING.md](CONTRIBUTING.md)). Gateway install skills are a kind of the first type: like provider skills, they ship a `payload/`.

- **Channel/provider install skills** — copy the relevant module(s) in (channels from the `channels` branch, providers from the skill's own `payload/`), wire imports, install pinned deps (e.g. `/add-discord`, `/add-slack`, `/add-whatsapp`, `/add-opencode`).
- **Utility skills** — ship code files alongside `SKILL.md` (e.g. a `scripts/` CLI or helper).
- **Gateway install skills** — install the one credential gateway this copy runs. Like provider skills (and unlike channel skills) these carry their implementation in the skill's own `payload/`, on `main` — no registry branch. Discovered by their `gateway.json` (e.g. `/add-onecli`, `/add-iron-proxy`).
- **Operational skills** — instruction-only workflows (`/setup`, `/debug`, `/customize`, `/init-first-agent`, `/manage-channels`, `/update-nanoclaw`).
- **Container skills** — loaded inside agent containers at runtime (`container/skills/`: `agent-browser`, `frontend-engineer`, `self-customize`, `welcome`; the selected gateway's agent skill and opt-in skills like `vercel-cli` and the channel formatters are copied in by the `/add-*` skill that adds their capability).

| Skill | When to Use |
|-------|-------------|
| `/setup` | First-time install, auth, service config |
| `/init-first-agent` | Bootstrap the first DM-wired agent (channel pick → identity → wire → welcome DM) |
| `/manage-channels` | Wire channels to agent groups with isolation level decisions |
| `/customize` | Adding channels, integrations, behavior changes |
| `/debug` | Container issues, logs, troubleshooting |
| `/update-nanoclaw` | Bring upstream updates into a customized install |
| `/add-onecli`, `/add-iron-proxy` | Install or refresh this copy's credential gateway |
| `/migrate-memory` | Carry a group's agent memory across a provider switch (operator-run, both directions) |

## Contributing

Before creating a PR, adding a skill, or preparing any contribution, you MUST read [CONTRIBUTING.md](CONTRIBUTING.md). It covers accepted change types, the skill types and their guidelines, `SKILL.md` format rules, and the pre-submission checklist.

## PR Hygiene

Before creating a PR, run these checks:

```bash
git diff upstream/main --stat HEAD
git log upstream/main..HEAD --oneline
```

Show the output and wait for approval. Installation-specific files (group files, .claude/settings.json, local configs) should not be included.

## Development

Run commands directly — don't tell the user to run them.

```bash
# Host (Node + pnpm)
pnpm run dev          # Host via tsx (no watch)
pnpm run build        # Compile host TypeScript (src/)
./container/build.sh  # Rebuild agent container image (nanoclaw-agent-v2-<slug>:latest)
pnpm test             # Host tests (vitest)

# Agent-runner (Bun — separate package tree under container/agent-runner/)
cd container/agent-runner && bun install   # After editing agent-runner deps
cd container/agent-runner && bun run test  # Container tests (bun test --isolate, as CI runs them)
```

Container typecheck is a separate tsconfig — if you edit `container/agent-runner/src/`, run `pnpm exec tsc -p container/agent-runner/tsconfig.json --noEmit` from root (or `bun run typecheck` from `container/agent-runner/`).

Service management (`<slug>` is per checkout; from the project root, `source setup/lib/install-slug.sh && systemd_unit` prints the unit name):
```bash
# Any platform: restart this checkout's host and wait until it answers
bash setup/lib/restart.sh

# macOS (launchd)
launchctl load   ~/Library/LaunchAgents/com.nanoclaw-v2-<slug>.plist
launchctl unload ~/Library/LaunchAgents/com.nanoclaw-v2-<slug>.plist
launchctl kickstart -k gui/$(id -u)/com.nanoclaw-v2-<slug>  # restart

# Linux (systemd)
systemctl --user start|stop|restart nanoclaw-v2-<slug>

# Linux without systemd (e.g. WSL): nohup launcher in the project root
bash start-nanoclaw.sh  # start or restart
```

## Troubleshooting

Check these first when something goes wrong:

| What | Where |
|------|-------|
| Host logs | `logs/nanoclaw.error.log` first (delivery failures, crash-loop backoff, warnings), then `logs/nanoclaw.log` for the full routing chain |
| Setup logs | `logs/setup.log` (overall), `logs/setup-steps/*.log` (per-step: bootstrap, environment, container, gateway, mounts, service, etc.) |
| Session DBs | `data/v2-sessions/<agent-group>/<session>/` — `inbound.db` (`messages_in`: did the message reach the container?), `outbound.db` (`messages_out`: did the agent produce a response?) |

Note: containers run with `--rm`, so their own logs are gone after exit. If an agent container this host started exits non-zero on its own, the host log keeps its last 10 stderr lines in a `Container exited non-zero` warning; `LOG_LEVEL=debug` logs every stderr line. A container adopted after a host restart gets neither.

## Timestamps

Two rules, no exceptions:

- **Storage**: every timestamp written from JS is `new Date().toISOString()` (ISO-8601 UTC with `Z`). Central SQL receives that timestamp as a parameter; never use `datetime('now')` or `strftime(...)` there because they are SQLite-specific and the naive shape is misparsed as local time by `new Date()`. SQLite-only mailbox SQL may use `strftime('%Y-%m-%dT%H:%M:%fZ','now')`. SQLite-only comparisons wrap both sides in `datetime()`.
- **Display**: anything shown to an agent or a user renders in the install timezone — `formatLocalTime` (prose) or `formatLocalStamp` (log lines) from `src/timezone.ts` / `container/agent-runner/src/timezone.ts`. `--json` output, DB values, and operator logs stay ISO.

An agent group can override the install timezone (`ncl groups config update --timezone <IANA>`, `""` clears; approval-gated for agent callers). The override grounds that group's scheduling (cron interpretation, `--process-after`, run-log stamps — effective immediately) and the container's `TZ` env (effective on respawn). Host-side operator display (`ncl` human output) stays in the install timezone. Resolution: `resolveGroupTimezone` in `src/container-config.ts` — group override → install global.

## Supply Chain Security (pnpm)

This project uses pnpm with `minimumReleaseAge: 4320` (3 days) in `pnpm-workspace.yaml`. New package versions must exist on the npm registry for 3 days before pnpm will resolve them.

**Rules — do not bypass without explicit human approval:**
- **`minimumReleaseAgeExclude`**: Never add entries without human sign-off. If a package must bypass the release age gate, the human must approve and the entry must pin the exact version being excluded (e.g. `package@1.2.3`), never a range.
- **`onlyBuiltDependencies`**: Never add packages to this list without human approval — build scripts execute arbitrary code during install.
- **`pnpm install --frozen-lockfile`** should be used in CI, automation, and container builds. Never run bare `pnpm install` in those contexts.

## Docs Index

| Doc | Purpose |
|-----|---------|
| [docs/architecture.md](docs/architecture.md) | Full architecture writeup |
| [docs/api-details.md](docs/api-details.md) | Host API + DB schema details |
| [docs/db.md](docs/db.md) | DB architecture overview: three-DB model, cross-mount rules, readers/writers map |
| [docs/db-central.md](docs/db-central.md) | Central DB (`data/v2.db`) — every table + migration system |
| [docs/db-session.md](docs/db-session.md) | Per-session `inbound.db` + `outbound.db` schemas + seq parity |
| [docs/agent-runner-details.md](docs/agent-runner-details.md) | Agent-runner internals + MCP tool interface |
| [docs/gateway-seam.md](docs/gateway-seam.md) | Credential-gateway seam: the provider contract, what core owns, availability, selection |
| [docs/isolation-model.md](docs/isolation-model.md) | Three-level channel isolation model |
| [docs/setup-wiring.md](docs/setup-wiring.md) | What's wired, what's open in the setup flow |
| [docs/architecture-diagram.md](docs/architecture-diagram.md) | Diagram version of the architecture |
| [docs/build-and-runtime.md](docs/build-and-runtime.md) | Runtime split (Node host + Bun container), lockfiles, image build surface, CI, key invariants |
| [docs/v1-to-v2-changes.md](docs/v1-to-v2-changes.md) | v1→v2 architecture diff — vocabulary for where v1 things moved |
| [docs/migration-dev.md](docs/migration-dev.md) | Migration development guide — testing, debugging, dev loop |
| [docs/provider-migration.md](docs/provider-migration.md) | Switching a live agent group between providers (e.g. Claude → Codex) — what carries over, rollback |
| [docs/customizing.md](docs/customizing.md) | Short intro to customizing via skills |
| [docs/skills-model.md](docs/skills-model.md) | The skills model in full: recipes, tests, upgrades, migrations |
| [docs/skill-guidelines.md](docs/skill-guidelines.md) | Authoritative checklist for writing a skill |
| [docs/skill-directives.md](docs/skill-directives.md) | `nc:` directive reference: fence grammar, the eight kinds, effects, guards, lint |
| [docs/skill-engine-seam.md](docs/skill-engine-seam.md) | Skill-engine consumer contract (wizard / pipeline / agent-relay) + boundary-rule rationale |
| [docs/templates.md](docs/templates.md) | Agent templates: what they are, stamping via `ncl groups create --template`, the setup wizard and an agent's `create_agent`, the gateway/MCP-credential model, supported providers, and how to contribute one |
| [docs/hardened-image.md](docs/hardened-image.md) | Opt-in: pull the agent image from a registry instead of building it |

## Container Build Cache

Agent-runner source (`container/agent-runner/src/`) and `container/skills/` are mounted read-only at spawn, so edits there need no image rebuild — Dockerfile, dependency and `cli-tools.json` changes do. To force a fully clean rebuild, prune the builder (`docker builder prune`) then re-run `./container/build.sh`. On an install that pulls its image (`NANOCLAW_HARDENED_IMAGE=true`), a bare `build.sh` only layers `cli-tools.json` on the pulled image; Dockerfile or agent-runner dependency edits need `./container/build.sh build`, which moves the install to local builds.

## Container Runtime (Bun)

The agent container runs on **Bun**; the host runs on **Node** (pnpm). They communicate only via session DBs — no shared modules. Details and rationale: [docs/build-and-runtime.md](docs/build-and-runtime.md).

**Gotchas — trigger + action:**

- **Adding or bumping a runtime dep in `container/agent-runner/`** → edit `package.json`, then `cd container/agent-runner && bun install` and commit the updated `bun.lock`. Do not run `pnpm install` there — agent-runner is not a pnpm workspace.
- **Bumping `@anthropic-ai/claude-agent-sdk`, `@modelcontextprotocol/sdk`, or any agent-runner runtime dep** → no `minimumReleaseAge` policy applies to this tree. Check the release date on npm, pin deliberately, never `bun update` blindly.
- **Writing a new named-param SQL insert/update in the container** → use `$name` in both SQL and JS keys: `.run({ $id: msg.id })`. `bun:sqlite` does not auto-strip the prefix the way `better-sqlite3` does on the host. Positional `?` params work normally.
- **Adding a test in `container/agent-runner/src/`** → import from `bun:test`, not `vitest`. Vitest runs on Node and can't load `bun:sqlite`. `vitest.config.ts` excludes this tree.
- **Adding a Node CLI the agent invokes at runtime** (like `agent-browser`, `claude-code`) → add a `{ "name", "version" }` entry, pinned to an exact version, to `container/cli-tools.json` (`"onlyBuilt": true` only for a native postinstall); `container/install-cli-tools.sh` installs it with pnpm. Don't add it in the Dockerfile (bypasses the manifest) or with `bun install -g` (bypasses the pnpm supply-chain policy).
- **Changing the Dockerfile entrypoint or the dynamic-spawn command** (the agent `ContainerSpec` in `composeSessionSpec`, `src/container-runner.ts`) → keep `exec bun ...` so signals forward cleanly. The image has no `/app/dist`; don't reintroduce a tsc build step.
- **Changing session-DB pragmas** (`container/agent-runner/src/mailbox/sqlite/connection.ts`) → `journal_mode=DELETE` is load-bearing for cross-mount visibility. Read the comment block at the top of the file first.

## CJK font support

Agent containers ship without CJK fonts by default (~200MB saved). If you notice signals the user works with Chinese/Japanese/Korean content — conversing in CJK, CJK timezone (e.g., `Asia/Tokyo`, `Asia/Shanghai`, `Asia/Seoul`, `Asia/Taipei`, `Asia/Hong_Kong`), system locale hint, or mentions of needing to render CJK in screenshots/PDFs/scraped pages — offer to enable it:

```bash
# Ensure .env has INSTALL_CJK_FONTS=true (overwrite or append)
grep -q '^INSTALL_CJK_FONTS=' .env && sed -i.bak 's/^INSTALL_CJK_FONTS=.*/INSTALL_CJK_FONTS=true/' .env && rm -f .env.bak || echo 'INSTALL_CJK_FONTS=true' >> .env

# Rebuild and restart so new sessions pick up the new image
./container/build.sh
bash setup/lib/restart.sh
```

`container/build.sh` reads `INSTALL_CJK_FONTS` from `.env` and passes it through as a Docker build-arg. Without CJK fonts, Chromium-rendered screenshots and PDFs containing CJK text show tofu (empty rectangles) instead of characters.
