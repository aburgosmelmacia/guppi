# Hermes Copilot for Melmacia Dev — Plan

## Objective

Create a right-side assistant panel in Melmacia Dev powered by a dedicated Hermes profile. The assistant acts as a conservative copilot for progressing tasks, using the same tmux/session workspace the user uses, with optional semi-autonomous execution per task.

The assistant must help move work forward faster while preserving human control over risky actions.

## Product shape

### Main UI

- Add a right-side drawer/panel in Melmacia Dev: `Hermes Copilot`.
- The panel can be opened/closed without leaving Focus/Tabs.
- It shows:
  - current task/session context
  - task status and automation mode
  - latest Hermes plan
  - latest action taken
  - blockers / questions
  - controls: start, pause, resume, stop, take over, ask for plan

### Task modes

Each task/session can be in one of these modes:

1. Manual
   - Hermes can analyze and propose next steps.
   - Hermes does not execute unless explicitly asked.

2. Assisted
   - Hermes proposes a plan and can perform small safe actions after confirmation.
   - Default for sensitive or unclear tasks.

3. Automatic
   - Hermes attempts to advance autonomously.
   - It should ask only when strictly necessary:
     - unclear objective
     - missing credentials/context
     - irreversible/risky action
     - infra change
     - PR/deploy/push/release boundary

### Session model

Hermes should use the same sessions as the user, not separate hidden workspaces by default.

Supported interactions:

- inspect current terminal/session state
- send input to an existing tmux pane/session
- read task metadata from Notion/Melmacia Dev
- update task progress/status
- create/update internal plan
- pause and hand back control to the user

Important: Hermes must behave as another operator in the same workspace, so the UI should make clear when Hermes is acting.

Updated decision: Hermes runs in a dedicated background tmux session hidden from Melmacia Dev session lists. The hidden session uses the reserved prefix `guppi-hermes-`. The right-side Copilot panel is the visible control surface for decisions, plan, rationale, questions and handoff notes. When Hermes needs to affect the user's visible session, it must do so through an explicit bridge/lock so the user can understand, pause or take over.

## Safety and governance

### Hard constraints

Hermes must not do these without explicit user authorization:

- open or merge pull requests
- push directly to protected/main branches
- deploy to production
- change infrastructure
- create/delete cloud resources
- modify secrets or credentials
- run destructive database operations
- perform irreversible actions

### Default environment constraints

- Work should happen in development/test environments by default.
- Production actions require explicit confirmation.
- Infrastructure changes require explicit confirmation even in development.
- PR creation can be prepared locally, but not opened/submitted unless approved.

### Allowed autonomous actions in Automatic mode

Decision: use a practical conservative policy.

Hermes may perform local, reversible development/test actions without asking when it has control and the task context is clear:

- inspect files/logs
- run read-only commands
- inspect repositories and local state
- write local code changes in a feature branch/worktree
- create local files
- run tests/lint/builds
- run development/test scripts
- update implementation notes
- prepare or update a plan
- update local GUPPI task automation state
- update task progress with factual status
- create local commits if checks pass and the diff matches the approved/current plan

Hermes must ask for explicit approval before:

- push
- opening pull requests
- merging pull requests
- deploys
- production actions
- infrastructure/cloud changes
- creating/deleting cloud resources
- changing secrets or credentials
- destructive database operations
- migrations with production risk
- changing shared sensitive configuration

## Hermes profile

Create a dedicated Hermes profile, e.g. `hermes-melmacia-dev`.

Profile responsibilities:

- understand Melmacia Dev workflows
- understand Notion task conventions
- understand GUPPI/tmux session model
- ask for objective/plan when missing
- operate conservatively
- keep a clear action log
- summarize progress when handing off

Profile prompt should include:

- conservative execution policy
- PR/deploy/infra restrictions
- task mode semantics
- how to use existing sessions
- how to ask for clarification
- how to report progress
- when to stop

## Architecture

### Components

1. Copilot UI panel
   - React component mounted at app shell level.
   - Can be opened from topbar and optionally per task/session.
   - Shows current Hermes state and controls.

2. Copilot backend API
   - Endpoints to start/pause/resume/stop Hermes runs.
   - Endpoints to read/update task automation settings.
   - Endpoint to send Hermes input/actions to a session.

3. Hermes runner
   - Long-running/background process per task/session.
   - Uses Hermes profile `hermes-melmacia-dev`.
   - Writes structured events to GUPPI.

4. Session bridge
   - Hermes runner uses a hidden tmux session named with prefix `guppi-hermes-`.
   - Hidden Hermes sessions are filtered out of Melmacia Dev dashboard, Focus and session APIs.
   - The bridge can read the user's visible session output when planning/taking over.
   - The bridge can inject input into the user's visible session only when Hermes has explicit control.
   - Uses an explicit control lock: either the user has control or Hermes has control.
   - If the user types while Hermes has control, Hermes pauses immediately and control returns to the user.
   - Hermes shows intended actions in the Copilot panel before/while acting.
   - Normal safe actions may execute directly while Hermes has control; sensitive actions require approval.
   - UI indicates when Hermes is typing/running.
   - User and Hermes can hand control back and forth while keeping execution transparent through the Copilot panel.

5. Task state store
   - GUPPI/Melmacia Dev is the operational source of truth for Hermes automation state.
   - Stores automation mode, runner status, last plan, last action, blockers, pending approvals and technical logs locally in GUPPI.
   - Notion is updated only when Hermes has meaningful progress/documentation to record and there is a Notion task associated with the session.
   - Sessions without an associated Notion task still work normally; their Hermes state remains local to GUPPI unless a task is linked later.

### State model

Per task/session:

```json
{
  "session": "TAR-1234",
  "taskId": "TAR-1234",
  "mode": "manual|assisted|automatic",
  "runnerStatus": "idle|planning|running|waiting|paused|blocked|completed|failed",
  "currentObjective": "...",
  "currentPlan": ["..."],
  "lastAction": "...",
  "lastUpdated": "ISO timestamp",
  "requiresApproval": false,
  "approvalReason": "...",
  "safetyLevel": "safe|needs-confirmation|forbidden"
}
```

## Suggested flows

### Enable automatic mode

1. User opens task/session in Focus.
2. User opens Hermes Copilot panel.
3. User toggles `Automatic`.
4. Hermes checks if objective is clear.
5. If unclear, Hermes asks:
   - objective
   - expected output
   - constraints
6. Hermes proposes plan.
7. If safe, Hermes begins executing.
8. UI logs progress and current action.

### Hermes needs approval

Hermes stops and asks when it detects:

- PR/push/deploy
- infra change
- production action
- unclear requirement
- credential issue
- destructive action

The panel shows a structured approval card:

- requested action
- why approval is needed
- expected impact/risk
- commands/changes Hermes intends to run when applicable
- options: approve once, reject, modify plan, switch to manual

Decision: approvals are not free-form chat messages. Sensitive actions must be approved through explicit structured UI controls so the action is clear and auditable.

### User takes over

1. User clicks `Take over`.
2. Hermes stops sending input.
3. Session remains open in the same visible terminal state.
4. Hermes records handoff summary in the Copilot chat panel.
5. User continues directly in the same session.

### Hermes takes over

1. User asks Hermes to continue from the Copilot panel.
2. Hermes reads the current visible terminal output and the last handoff/context.
3. Hermes states its next intended action in the Copilot panel.
4. Hermes injects input into the same visible terminal session.
5. The Copilot panel keeps showing decisions, plan changes, questions and safety stops.

## Implementation phases

### Phase 1 — Read-only copilot panel

- Add right-side Hermes panel.
- Show current session/task context.
- Add task mode selector: Manual / Assisted / Automatic.
- Store mode locally.
- Add action log placeholder.
- No autonomous execution yet.

### Phase 2 — Planning mode

- Add backend endpoint to request Hermes plan for current task/session.
- Hermes reads current terminal/task context.
- Hermes returns objective, plan, questions, risks.
- UI displays plan and allows approve/edit.

### Phase 3 — Controlled execution

- Hermes can send commands/input to the same visible tmux session.
- Hermes can read output from that same session.
- Add pause/stop/takeover controls.
- Add `Hermes acting` indicator directly in the session UI.
- Add Copilot chat messages for every meaningful decision/action.
- Add safety gate for PR/deploy/infra.

### Phase 4 — Automatic task advancement

- Automatic mode loop:
  - inspect state
  - update plan
  - execute safe next step
  - run checks
  - update progress
  - stop on blocker/approval need
- Persist action history.
- Notify user when attention is required.

### Phase 5 — Team visibility

- Task dashboard shows automation mode and Hermes status.
- Add filters: automatic, blocked, waiting approval, running.
- Optional Notion sync for automation status/progress.

## Backlog

### Epic 1: Copilot UI

- Add right-side drawer/panel shell.
- Add topbar button for Hermes.
- Show current task/session metadata.
- Add close/open behavior.
- Add mode toggle.
- Add action log.
- Add structured approval card UI.

### Epic 2: Task automation state

- Define local state schema.
- Persist per task/session.
- Add API read/update.
- Surface mode/status in Focus and Tasks.

### Epic 3: Hermes profile

- Define `hermes-melmacia-dev` profile prompt.
- Add safety policy.
- Add task planning behavior.
- Add handoff summary format.

### Epic 4: Session integration

- Read current tmux pane/session context.
- Send input to existing visible session safely.
- Implement explicit user/Hermes control lock.
- Pause Hermes immediately when user types.
- Show Hermes intended/current action in the Copilot panel.
- Show Hermes activity indicator.

### Epic 5: Safety gates

- Implement practical conservative policy.
- Allow local reversible development/test actions while Hermes has control.
- Detect risky commands/actions.
- Require approval for PR/push/deploy/infra/secrets/production/destructive DB/shared sensitive config.
- Add audit log for approved actions.

### Epic 6: Automatic mode loop

- Implement autonomous runner lifecycle.
- Pause/resume/stop.
- Ask only when necessary.
- Update task progress.

## Open decisions

1. Where should automation state live initially?

Decision: GUPPI/Melmacia Dev is the operational state store. Hermes mode, runner state, plan, approvals, blockers and technical activity live in GUPPI. Notion is not the source of truth for automation internals.

Notion is used as a documentation/progress sink only when it makes sense:
- if the session is linked to a Notion task, Hermes can write meaningful progress back to that task
- if there is no associated task, Hermes continues locally without requiring Notion
- if a task is linked later, relevant handoff/progress can be written then

2. Should Hermes type directly into the user-visible terminal or use a side channel?

Updated decision: Hermes has its own background tmux session hidden from Melmacia Dev, using prefix `guppi-hermes-`. The user-facing right-side Copilot panel is the interaction surface. Hermes may read/inject into the visible user session only through an explicit bridge and control lock. Hidden Hermes sessions must not appear in Focus/dashboard/session lists.

3. How should Hermes avoid input collisions with the user?

Decision: use an explicit control lock, with actions visible in the Copilot panel.

Rules:
- either the user has control or Hermes has control
- when Hermes has control, it may inject safe terminal input into the visible session
- if the user types/clicks to take over, Hermes pauses immediately
- Hermes displays the intended/current action in the right-side Copilot chat/panel
- sensitive actions still require explicit approval

4. Which shortcut opens Hermes Copilot?

Recommendation: topbar button first; keyboard shortcut later after avoiding conflicts with terminal shortcuts.

5. What can Hermes do without explicit approval?

Decision: practical conservative policy.

Hermes may do local reversible development/test work autonomously while it has control: read, edit local files, run checks, execute dev/test scripts, update local state, and optionally create local commits if enabled for the task.

Hermes must stop for explicit approval before push, PR, merge, deploy, production, infra/cloud, secrets, destructive DB actions, risky migrations or shared sensitive config changes.

Future direction: add configurable permission levels per task after the first version is stable.

6. What is the minimum approval UI?

Decision: structured approval cards in the right-side Copilot panel.

Each approval card includes:
- requested action
- reason approval is required
- expected impact/risk
- commands or changes Hermes intends to run, when applicable
- buttons: approve once, reject, modify plan, switch to manual

Free-form chat approval is not enough for sensitive actions. Approvals should be explicit and auditable from UI controls.

7. Should Automatic mode be allowed to commit locally?

Decision: yes. Hermes may create local commits automatically after successful checks, but only for local development/test work.

Conditions:
- task is in Automatic mode or Assisted mode with execution enabled
- no sensitive action is involved
- reasonable checks/tests/lint/builds pass
- diff matches the current plan
- commit message is clear
- commit stays local
- no push/PR/merge/deploy without structured approval

The Copilot panel must record:
- commit hash
- summary
- checks executed
- main files changed

## Non-goals for first version

- No production deploy automation.
- No autonomous PR creation/opening.
- No secret/infra modification.
- No hidden sessions visible to users in normal Melmacia Dev session lists. Hermes background sessions are allowed, but must be controlled/audited through the Copilot panel.
- No multi-agent scheduling across many tasks until one-task loop is stable.

## Success criteria

- User can open Hermes panel from Melmacia Dev.
- User can set a task to Manual/Assisted/Automatic.
- Hermes can create a plan from current session/task context.
- Hermes can advance a task in development/test without unsafe actions.
- Hermes stops and asks before PR/deploy/infra/production actions.
- User can take over at any moment.
- Other people can see which tasks are automatic/running/blocked.
