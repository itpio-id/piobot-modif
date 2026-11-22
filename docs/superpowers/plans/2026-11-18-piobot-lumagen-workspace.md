# PioBot Lumagen Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Move PioBot chat to Lumagen-first with safe fallback, role-aware wording, demo isolation, and the requested access UI.

**Architecture:** Add a small Lumagen adapter to the server chat route. The route keeps local authorization and write endpoints as the enforcement boundary; Lumagen supplies the conversation response and Kie is only invoked when the primary provider fails. The static workspace client owns login-gate presentation and stores only ephemeral Lumagen interaction state.

**Tech Stack:** Node.js serverless functions, static HTML/CSS/JS, Vercel environment variables, Lumagen Chat API, Kie fallback.

**Spec:** `docs/superpowers/specs/2026-11-18-piobot-lumagen-workspace-design.md`

## Global Constraints

- `LUMA_API_KEY` stays in Vercel and is never written to tracked files or returned by an API.
- Lumagen is primary; Kie is fallback only.
- Demo is nonpersistent and must not reach production data writes.
- Authenticated labels use `Bos Pio` for Owner and the checker username for staff.

## Review Focus

- Lumagen timeout, malformed JSON, or empty content must reach Kie fallback without leaking provider details.
- A returned `interaction_id` must be sent on the next Lumagen turn and cleared on New Chat/logout.
- Demo must be denied from all mutating action routes even if the browser posts a crafted payload.
- The login gate must remain reachable at narrow mobile widths and not be dismissible while unauthenticated.
- Owner/PioChecker labels must not expose an email or unrelated account name.

---

### Task 1: Lumagen provider adapter and fallback

**Files:**
- Create: `api/_lib/lumagen.js`
- Modify: `api/chat.js`
- Test: `test/lumagen.test.cjs`

**Interfaces:**
- Produces `askLumagen({ query, interactionId, signal }) -> { reply, interactionId, conversationId, references }`.
- `api/chat.js` returns `interaction_id` on successful Lumagen replies.

- [ ] Write tests for valid Lumagen response normalization and provider failure.
- [ ] Run `node --test test/lumagen.test.cjs` and observe failure.
- [ ] Implement adapter with 15-second timeout and no secret-bearing errors.
- [ ] Make `api/chat.js` use Lumagen before Kie and pass interaction state.
- [ ] Re-run the tests and `node --check api/chat.js`.

### Task 2: Workspace voice, demo safety, and access state

**Files:**
- Modify: `api/_lib/auth.js`, `api/_lib/auth/staff.js`, `api/chat/action.js`, `api/_lib/auth/session.js`
- Test: `test/demo-access.test.cjs`

**Interfaces:**
- Demo session has `role: "demo"` and no persistent write permission.
- Session response exposes `username` for staff and the display label for the client.

- [ ] Write failing tests for demo write rejection and labels.
- [ ] Implement an ephemeral demo sign-in and reject demo write actions.
- [ ] Re-run focused tests plus existing auth/chat tests.

### Task 3: Login gate and workspace layout

**Files:**
- Modify: `index.html`, `assets/piobot-home.css`
- Test: `test/workspace-ui-contract.test.cjs`

**Interfaces:**
- Client sends `lumagenInteractionId` and applies returned `interaction_id`.
- `renderAccessIdentity(session)` renders the Owner/Checker/demo label in the former tutorial position.

- [ ] Write failing UI-contract tests for login copy, demo option, identity slot, and Lumagen state wiring.
- [ ] Implement centered mandatory Login PioAssistant gate, role-aware identity, sidebar tutorial/theme placements, and decision wording.
- [ ] Run focused tests and a browser smoke test for desktop and mobile layout.

### Task 4: Prompt and production configuration

**Files:**
- Create: `MASTER_PROMPT.md`
- Modify: Vercel Production `LUMA_API_KEY`

- [ ] Create a PioBot/ITPIO Workspace master prompt without a credential.
- [ ] Add the user-provided Lumagen key to Vercel Production only.
- [ ] Deploy a candidate, smoke-test Lumagen primary, fallback behavior, login gate, and demo write denial.
- [ ] Promote only after checks pass.
