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

    subgraph Maintenance["Maintenance"]
        DPD["dockerfile-patch-drift"]
    end

    Push --> GK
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

    Sched --> CQL
    Sched --> SU
    Sched --> DPD

    Manual --> E2E
    Manual --> CQL
    Manual --> SU
    Manual --> DPD
```

---

## Workflows

### CI / Orchestration

| File                                   | Trigger                                 | Purpose                                                                                                           |
| -------------------------------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| [gatekeeper.yml](gatekeeper.yml)       | push to `main` / tag `v*`               | Orchestrates CI/CD: fans out lint, e2e, and security scans, gates docker-publish on all passing                   |
| [lint-and-test.yml](lint-and-test.yml) | PR to `main` / `workflow_call`          | Lint, typecheck, build, unit tests (Node 24.x), pnpm audit, multi-arch `docker-smoke-test` (HTTP + Native SQLite) |
| [e2e.yml](e2e.yml)                     | PR to `main` / manual / `workflow_call` | End-to-end tests via Playwright                                                                                   |

### Security

| File                                         | Trigger                                    | Purpose                                                                                            |
| -------------------------------------------- | ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| [codeql.yml](codeql.yml)                     | PR / weekly / manual / `workflow_call`     | CodeQL static analysis for `javascript-typescript` and `actions`                                   |
| [secrets-scanning.yml](secrets-scanning.yml) | PR to `main` / `workflow_call`          | TruffleHog (verified secrets) + Gitleaks scanning                                                  |
| [security-update.yml](security-update.yml)   | weekly / PR / manual / `workflow_call`     | Docker image Trivy scan (CRITICAL/HIGH/MEDIUM), SARIF upload, auto-creates GitHub issue on scheduled/manual failure |

### Release & Publishing

| File                                     | Trigger                                        | Purpose                                                                                                   |
| ---------------------------------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| [publish-npm.yml](publish-npm.yml)       | `workflow_call` from docker-publish            | Publishes to npm with version verification                                                                |
| [docker-publish.yml](docker-publish.yml) | `workflow_call` from gatekeeper (v* tag push)  | Multi-arch Docker build (amd64 + arm64), `smoke-test`, Docker Scout & Trivy scans, manifest merge, npm publish, Docker Hub description update |

### Maintenance

| File                                                     | Trigger                   | Purpose                                                                                             |
| -------------------------------------------------------- | ------------------------- | --------------------------------------------------------------------------------------------------- |
| [dockerfile-patch-drift.yml](dockerfile-patch-drift.yml) | schedule / PR / dispatch  | Checks `package.json` dependency overrides against npm registry and verifies Dockerfile npm cleanup |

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
| `NPM_TOKEN`           | gatekeeper → docker-publish → publish-npm | npm registry authentication    |
| `DOCKER_USERNAME`     | gatekeeper → docker-publish     | Docker Hub login               |
| `DOCKER_PASSWORD`     | gatekeeper → docker-publish     | Docker Hub login (mapped to `DOCKER_TOKEN` input) |
| `DOCKERHUB_DESC_TOKEN`| gatekeeper → docker-publish     | Docker Hub README sync         |
| `GITLEAKS_LICENSE`    | secrets-scanning                | Gitleaks Enterprise license    |

---

## Editing Guidelines

- **YAML workflows** — edit directly, commit to `main` or via PR
