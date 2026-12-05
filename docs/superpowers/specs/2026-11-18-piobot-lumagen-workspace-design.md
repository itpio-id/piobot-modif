# PioBot Lumagen Workspace Design

## Intent

Make Lumagen the primary conversation engine for PioBot and ITPIO Workspace, preserve Kie only as a server-side fallback, and make access/status/decision language match the people using the workspace.

## Decisions

- Lumagen is called first for every normal chat turn and receives the prior Lumagen interaction ID. Kie runs only when Lumagen is unavailable or returns an invalid response.
- Workspace writes remain server-side and confirmed. Lumagen is given the PioBot workspace contract and produces the next conversational turn; existing local action endpoints remain the only writers to Google, ClickUp, Calendar, and PioSales.
- The UI uses a mandatory, centered `Login PioAssistant` gate. Demo is a signed ephemeral role: it can exercise Owner-like screens but never writes or reads production workspace data.
- Owner greeting is `Bos Pio`; PioChecker greeting uses its username. The authenticated identity takes the current tutorial position; tutorial and theme controls move to the requested sidebar locations.

## Constraints

- Never commit or render the Lumagen key. Store `LUMA_API_KEY` only in Vercel.
- Retain authentication checks at every server-side write boundary.
- The Lumagen API only documents chat and interaction IDs; tool calls are not assumed to exist.
- Replies requesting a decision end with: `Silakan berikan jawaban: “ya” atau “tidak, karena …”.`

## Acceptance checks

- A primary Lumagen request returns response text and carries its interaction ID to the next turn.
- A malformed/unavailable Lumagen response falls back to Kie without exposing secrets.
- Demo requests cannot invoke data-writing action endpoints.
- Login is centered and blocking until a role is selected; tutorial/location changes work on desktop and mobile.
