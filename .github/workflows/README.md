# CI/CD Workflows

This directory contains all GitHub Actions workflows for the **db-mcp** project. The pipeline is organized into three layers: continuous integration, security scanning, and automated release/publishing.

## Workflow Map

```mermaid
flowchart LR
    subgraph Triggers["Triggers"]
        Push["push to main / tag v*"]
        PR["pull_request"]
        Sched["schedule (cron)"]
        Manual["workflow_dispatch"]
    end

    subgraph CI["CI"]
        GK["gatekeeper (orchestrator)"]
        LT["lint-and-test"]
        E2E["e2e"]
    end

    subgraph Security["Security"]
        CQL["codeql"]
        SS["secrets-scanning"]
        SU["security-update"]
    end

    subgraph Release["Release"]
        NPM["publish-npm"]
        DP["docker-publish"]
    end

    subgraph Agentic["Agentic Workflows (Copilot)"]
        DDD["docs-drift-detector"]
        WDD["wiki-drift-detector"]
    end

    subgraph Maintenance["Maintenance"]
        DPD["dockerfile-patch-drift"]
        AM["agentics-maintenance"]
    end

    Push --> GK
    Push -->|push to main| SS
    GK -->|workflow_call| LT
    GK -->|workflow_call| E2E
    GK -->|workflow_call| CQL
    GK -->|workflow_call| SS
    GK -->|workflow_call| SU
    GK -->|tag v* all gates pass| DP
    DP -->|after Docker push| NPM

    PR --> LT
    PR --> E2E
    PR --> CQL
    PR --> SS
    PR --> SU
    PR --> DPD
    PR --> DDD
    PR --> WDD

    Sched --> CQL
    Sched --> SU
    Sched --> DPD
    Sched --> AM

    Manual --> E2E
    Manual --> CQL
    Manual --> SU
    Manual --> DPD
    Manual --> AM
```

---

## Workflows

### CI / Orchestration

| File                                   | Trigger                                 | Purpose                                                                                                           |
| -------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [gatekeeper.yml](gatekeeper.yml)       | push to `main` / tag `v*`               | Orchestrates CI/CD: fans out lint + security scans, gates docker-publish on all passing                           |
| [lint-and-test.yml](lint-and-test.yml) | PR to `main` / `workflow_call`          | Lint, typecheck, build, unit tests (Node 24.x), pnpm audit, multi-arch `docker-smoke-test` (HTTP + Native SQLite) |
| [e2e.yml](e2e.yml)                     | PR to `main` / manual / `workflow_call` | End-to-end tests via Playwright                                                                                   |

### Security

| File                                         | Trigger                                    | Purpose                                                                                            |
| -------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| [codeql.yml](codeql.yml)                     | PR / weekly / manual / `workflow_call`     | CodeQL static analysis for `javascript-typescript` and `actions`                                   |
| [secrets-scanning.yml](secrets-scanning.yml) | push to `main` / PR / `workflow_call`      | TruffleHog (verified secrets) + Gitleaks scanning                                                  |
| [security-update.yml](security-update.yml)   | weekly / PR / manual / `workflow_call`     | Docker image Trivy scan (CRITICAL/HIGH/MEDIUM), SARIF upload, auto-creates GitHub issue on failure |

### Release & Publishing

| File                                     | Trigger                                        | Purpose                                                                                                   |
| ---------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [publish-npm.yml](publish-npm.yml)       | `workflow_call` from docker-publish            | Publishes to npm with version verification                                                                |
| [docker-publish.yml](docker-publish.yml) | `workflow_call` from gatekeeper (v* tag push)  | Multi-arch Docker build (amd64 + arm64), Docker Scout & Trivy scans, manifest merge, npm publish, Docker Hub description update |

### Maintenance

| File                                                     | Trigger                   | Purpose                                                                                             |
| -------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- |
| [dockerfile-patch-drift.yml](dockerfile-patch-drift.yml) | schedule / PR / dispatch  | Checks `package.json` dependency overrides against npm registry and verifies Dockerfile npm cleanup |
| [agentics-maintenance.yml](agentics-maintenance.yml)     | daily schedule / dispatch / workflow_call | Auto-generated `gh-aw` maintenance workflow for expiring safe outputs and agentic workflow upkeep   |

### Agentic Workflows (GitHub Copilot)

These are AI-powered workflows using [GitHub Copilot Coding Agent](https://docs.github.com/en/copilot/using-github-copilot/using-copilot-coding-agent-to-work-on-tasks/about-assigning-tasks-to-copilot). Each `.md` file contains the agent prompt; the corresponding `.lock.yml` is the auto-generated compiled workflow (**do not edit `.lock.yml` files**).

| Prompt                                           | Lock File                                                    | Schedule             | Purpose                                                                                  |
| ------------------------------------------------ | ------------------------------------------------------------ | -------------------- | ---------------------------------------------------------------------------------------- |
| [docs-drift-detector.md](docs-drift-detector.md) | [docs-drift-detector.lock.yml](docs-drift-detector.lock.yml) | PR (on code changes) | Audits README, DOCKER_README, CONTRIBUTING for drift against code changes                |
| [wiki-drift-detector.md](wiki-drift-detector.md) | [wiki-drift-detector.lock.yml](wiki-drift-detector.lock.yml) | PR (on code changes) | Audits Wiki documentation for drift against code changes                                 |

---

## Release Pipeline

The full CI validation pipeline runs on pushes to `main` and `v*` tags, while publishing triggers on `v*` tag pushes only:

```
push to main / tag v*
  → gatekeeper (orchestrator)
      ├── lint-and-test  ──┐
      ├── e2e              │
      ├── codeql           ├── all must pass
      ├── secrets-scanning ┤
      └── security-update ─┘
            ↓ all gates pass
          docker-publish (multi-arch build + Docker Scout + npm publish)
```

For manual feature releases, the maintainer runs `/bump-deploy` locally which pushes a tag, triggering the gatekeeper pipeline.

---

## Secrets Required

| Secret                | Used By                         | Purpose                        |
| --------------------- | ------------------------------- | ------------------------------ |
| `GITHUB_TOKEN`        | security-update, workflows      | Git operations, issue creation |
| `NPM_TOKEN`           | publish-npm                     | npm registry authentication    |
| `DOCKER_USERNAME`     | docker-publish                  | Docker Hub login               |
| `DOCKER_PASSWORD`     | gatekeeper → docker-publish     | Docker Hub login (mapped to `DOCKER_TOKEN` input) |
| `DOCKERHUB_DESC_TOKEN`| docker-publish                  | Docker Hub README sync         |
| `GITLEAKS_LICENSE`    | secrets-scanning                | Gitleaks Enterprise license    |
| `COPILOT_GITHUB_TOKEN`| docs/wiki drift detectors       | Copilot CLI agentic analysis   |

---

## Editing Guidelines

- **YAML workflows** — edit directly, commit to `main` or via PR
- **Agentic `.md` prompts** — edit the `.md` file, then run `gh aw compile` to regenerate the `.lock.yml`
- **`.lock.yml` files** — **never edit manually**; always regenerate via `gh aw compile`
