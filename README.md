# CapyShift — Crash-Safe Night-Shift Engineering Crew

<p align="center">
  <img src="assets/capyshift-comic.png" alt="CapyShift 4-Panel Night Shift Comic Strip" width="100%" />
</p>

**CapyShift** is an autonomous, crash-safe four-agent engineering crew built with **Sonar Tirion** and orchestrated on **Future AGI Omega** that clears SonarQube bugs, security hotspots, code smells, and flaky tests while you sleep. Every code change is delegated to **Tirion CLI** inside an Omega-supervised sandbox, gated strictly by unit tests and the **SonarQube Quality Gate**, and never touches `main` without passing every check. If the process is killed with `SIGKILL` at 3:12 AM, Omega resumes from the exact atomic checkpoint on disk with zero repeated work. At sunrise, the crew hands you an interactive **Morning Handover Report** complete with a 4-panel capybara comic recap, narrated voice briefing, before/after SonarQube metrics, and a brutally honest *"What Broke & What I Refused to Touch"* audit.

---

## The Problem We're Solving

Every engineering team accumulates recurring overnight chores—cent-rounding bugs, weak `Math.random()` tokens, timing-unsafe signature checks, code smells, and flaky timer tests—that silently rot codebases because nobody wants to spend sprint cycles on them. Existing AI coding scripts can patch files, but **no senior SRE or platform engineer trusts an unsupervised bot running at 3 AM**: if a script crashes mid-run it repeats work or corrupts branches, if it guesses on a risky billing migration it causes an outage, and by morning nobody can verify whether its changes actually meet production quality gates.

## Our Solution

CapyShift closes the loop between **code quality truth (SonarQube Cloud)**, **safe automated editing (Tirion CLI)**, and **crash-proof multi-agent orchestration (Omega)**:

1. **Scout Capybara** scans the repository via SonarQube rules and baseline tests, scoring every finding by blast radius.
2. **Omega Multi-Agent Handoffs** route low-risk issues to **Surgeon Capybara** while explicitly blocking high-risk zones (like multi-tenant billing schema migrations) behind a `requireApproval` policy so the crew refuses to guess.
3. **Surgeon Capybara** supervises **Tirion (`tirion --prompt`)** through Omega's `SubagentSupervisor` to apply surgical fixes inside an isolated workspace under strict file-count guardrails.
4. **Gatekeeper Capybara** runs the full test suite and re-evaluates the **SonarQube Quality Gate**—automatically rolling back the workspace if any check stays red.
5. **Barista Capybara** compiles a transparent Morning Handover (HTML dashboard, Markdown digest, Slack Block Kit JSON, 4-panel comic strip, and voice briefing) so you wake up to verified, ready-to-review changes.

---

## Architecture

```mermaid
flowchart LR
    SQ[(SonarQube Cloud<br/>API & Quality Gate)] --> Scout[1. Scout Capybara<br/>Scan & Soak Tests]
    Scout --> Triage{2. Omega Handoff Router<br/>requireApproval Policy}
    Triage -->|High Blast Radius| Human[Quarantined for Human<br/>Omega FileMemoryStore]
    Triage -->|Low-Risk Safe Fix| Surgeon[3. Surgeon Capybara<br/>Omega SubagentSupervisor]
    Surgeon -->|tirion --prompt| Tirion[Sonar Tirion CLI<br/>Sandboxed Worker]
    Tirion --> Gatekeeper[4. Gatekeeper Capybara<br/>Tests + SonarQube Gate]
    Gatekeeper -->|RED: Auto-Rollback| Human
    Gatekeeper -->|GREEN: Verified| Barista[5. Barista Capybara<br/>Morning Handover Report]

    CK[(Atomic Disk Checkpoints<br/>checkpoint.json + effects.jsonl)] -.->|SIGKILL Safe Resume<br/>0 Repeated Steps| Scout
    CK -.-> Triage
    CK -.-> Surgeon
    CK -.-> Gatekeeper
    CK -.-> Barista
```

---

## Sponsors Used

| Sponsor | Product / Package | Role in CapyShift |
|---|---|---|
| **Sonar** | **Tirion CLI** (`tirion --prompt`) | Used both to build CapyShift and as the runtime coding worker invoked headlessly by our Surgeon agent inside Omega's `SubagentSupervisor`. |
| **Sonar** | **SonarQube Cloud** (REST API + Quality Gate) | Supplies the issue backlog (`/api/issues/search`, `/api/hotspots/search`), enforces our repo's own CI quality gate (`sonar-project.properties`), and gates every overnight fix before handover. |
| **Future AGI** | **`@future-agi/omega-core`** | Powers the crash-safe `AgentWorkflowRunner` (Cookbook 39), `createOmega` multi-agent handoffs with `requireApproval` guardrails (Cookbook 45), and `SubagentSupervisor` CLI supervision (Cookbook 52). |
| **Future AGI** | **`@future-agi/omega-sdk`** | Provides the Omega agent/harness SDK surface installed alongside core for production agent runs and tracing. |
| **Future AGI** | **`@future-agi/omega-memory`** | Persists cross-shift lessons and quarantined high-risk items in `FileMemoryStore` (`runs/capyshift-memory.json`) so future shifts remember what was held for human review. |

---

## Sponsor Deep-Dives

### Sonar — Tirion & SonarQube Cloud

CapyShift targets the **"Best"** integration tier where Sonar tools are not an afterthought—they form the start and end of every autonomous loop:

- **Tirion as a Supervised Worker (`src/tirion/worker.mjs`)**: Rather than calling raw chat completions to rewrite source files, Surgeon delegates each scoped issue to `tirion -C <workspace> --prompt "<issue prompt>"` via Omega's `SubagentSupervisor` (`FileSubagentSessionStore` records every session encrypted at rest in `runs/<shift-id>/tirion-sessions.json`). When running offline/keyless during judge evaluation (`TIRION_ENABLED=0`), the exact same Omega supervision pipeline runs a deterministic local worker so every test and pull-the-plug drill is 100% reproducible out of the box.
- **SonarQube Cloud Closed Loop (`src/sonarqube/client.mjs`)**: Queries `/api/issues/search`, `/api/hotspots/search`, and `/api/qualitygates/project_status` when `SONAR_TOKEN` and `SONAR_PROJECT_KEY` are configured, with a built-in local Sonar rule engine (`S2164`, `S2245`, `S2068`, `S3504`, `S1481`, `S1440`, `S3776`) for zero-credential local verification.
- **Zero-Trust Gatekeeping**: Gatekeeper refuses to mark a shift green until both `node --test` and the SonarQube Quality Gate return `OK`; any regression triggers an automatic workspace rollback.

### Future AGI — Omega (`@future-agi/omega-core`, `@future-agi/omega-sdk`, `@future-agi/omega-memory`)

CapyShift combines four Omega capabilities into one cohesive night-shift runtime:

- **Crash-Safe Checkpointed Workflow (Cookbook 39 — `src/agents/crew.mjs`)**: `AgentWorkflowRunner` executes a 6-step `defineWorkflow` graph (`scout_scan → triage_handoff → surgeon_fix → gatekeeper_verify → barista_summary → finalize_report`). After every superstep, `onEvent` atomically writes `checkpoint.json.tmp` and `renameSync`s to `checkpoint.json`. On `--resume`, `runner.resume(...)` jumps straight to `checkpoint.nextNodeIds` without repeating any completed step.
- **Policy-Gated Multi-Agent Handoffs (Cookbook 45 — `src/agents/crew.mjs`)**: `createOmega` routes every finding from `scout` via `OMEGA_HANDOFF_TOOL_NAME`. High-risk targets (such as `migrateLegacyBillingTenant` in `demo-target/src/auth.mjs`) trigger `{ toAgentId: "human_approval", requireApproval: true }`, blocking autonomous edits and surfacing an honest escalation in the Morning Report.
- **CLI Subagent Supervision (Cookbook 52 — `src/tirion/worker.mjs`)**: `SubagentSupervisor`, `LocalSandbox`, `createShellSubagentProfile`, and `FileSubagentSessionStore` isolate and timeout-guard every coding worker invocation.
- **Persistent Cross-Shift Memory (`src/memory/shift-memory.mjs`)**: `FileMemoryStore` from `@future-agi/omega-memory` stores every quarantined item and verified fix across shifts (`scope: "agent"`, `agentId: "capyshift"`).

---

## Quickstart (pnpm)

Requires **Node.js ≥ 22.18** and **pnpm**.

```bash
# 1. Install dependencies
pnpm install

# 2. Run the full test suite (unit + integration + live SIGKILL pull-the-plug test)
pnpm test

# 3. Run a complete Night Shift against the included demo-target service
pnpm run shift

# 4. Open the interactive Morning Handover Dashboard (http://localhost:4173)
pnpm run dashboard
```

### Live Judge Pull-the-Plug Test (1 Command)

Run our automated `SIGKILL` drill to verify crash recovery with **0 repeated steps**:

```bash
pnpm run pull-the-plug
```

What happens:
1. Spawns CapyShift in a child process and executes `scout_scan`, `triage_handoff`, and `surgeon_fix`, writing atomic Omega checkpoints after every superstep.
2. Sends **`SIGKILL` (`kill -9`)** mid-shift during `gatekeeper_verify`.
3. Restarts CapyShift with `--resume` on the same shift directory.
4. Verifies via `runs/<shift-id>/effects.jsonl` that `scout_scan=1`, `triage_handoff=1`, `surgeon_fix=1` (**zero repeated work**), `gatekeeper_verify=1`, and that the SonarQube Quality Gate passes and produces `morning-report.html`.

You can also test manually at any time:
```bash
pnpm run shift -- --shift-id my-night-run
# Press Ctrl+C or kill -9 mid-run, then:
pnpm run resume -- --shift-id my-night-run
```

### Enable Live Tirion CLI & SonarQube Cloud

Copy `.env.example` to `.env` and set:
```bash
TIRION_ENABLED=1
SONAR_TOKEN=your_sonarqube_cloud_token
SONAR_PROJECT_KEY=chinesepowered2_hack-nightshift
OMEGA_LIVE_MODEL=openai:gpt-4o-mini
```

---

## Project Structure

```text
src/
  agents/crew.mjs           # 4-capybara Omega workflow, handoffs, atomic checkpoint/resume
  tirion/worker.mjs         # Omega SubagentSupervisor wrapping `tirion --prompt`
  tirion/local-patcher.mjs  # Deterministic offline CLI worker for keyless judge verification
  sonarqube/client.mjs      # SonarQube Cloud REST API client + local Sonar rule engine
  memory/shift-memory.mjs   # @future-agi/omega-memory FileMemoryStore wrapper
  report/morning-report.mjs # Interactive HTML, Markdown & Slack Morning Handover generator
  pull-the-plug.mjs         # Automated SIGKILL crash-recovery verification harness
  dashboard-server.mjs      # Local web dashboard serving Morning Reports (port 4173)
  cli.mjs                   # CLI entrypoint (shift, resume, report)
demo-target/                # Seeded Node.js service with real bugs, hotspots, and flaky test
test/capyshift.test.mjs     # End-to-end test suite (node --test + lcov coverage)
assets/                     # CapyShift mascot, 4-panel night-shift comic, voice briefing
runs/                       # Timestamped shift logs, checkpoints, effects & Morning Reports
```

---

## License

MIT — see [LICENSE](LICENSE). Built during the Night Shift Hackathon (Dec 17–23, 2026).
