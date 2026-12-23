---
name: pull-request-authoring
description: "Prepare and open a pull request for OG Lab: target dev, follow the development and production deployment flow, and write the required English title, type, description, context and motivation, and AI usage disclosure."
---

# Pull request authoring

Use this skill when preparing, creating, or updating a pull request for the OG Lab backend.

## Branch and deployment flow

The whole flow, step by step, is in [docs/workflow.md](../../../docs/workflow.md); the steps below are the ones that bind a pull request.

1. Keep implementation work on a feature branch created from `origin/dev`; do not commit implementation directly to `dev` or `main`.
2. Open every pull request with `dev` as its base branch. `main` takes no pull request: it moves only through the «Deploy main» job (`docs/ci-cd.md`).
3. Run `npm run pipeline` from the repository root and require it to pass immediately before opening or updating the PR; GitHub Actions then runs the same checks, and «CI passed» must be green to merge. Do not substitute partial checks or claim a pass without evidence.
4. Before pushing any branch changes, run `npm run pipeline` and require success. If it fails or prerequisites are unavailable, do not push; report the blocker.
5. After the pipeline passes, commit the requested changes and push them to the current feature branch by default. Never push directly to `dev` or `main`; honor an explicit request not to commit or push and report any publication blocker.
6. A pull request does not itself reach `main` or deploy to production. Do not merge a pull request, run «Deploy main», trigger a deployment, or claim a production release unless explicitly requested and authorized.
7. Before opening the PR, inspect the branch diff against `dev` and check the working tree. Report checks that could not be run; never claim a check passed without evidence.
8. Before opening the PR, complete the project-wide [customization and architecture consistency review](../../../AGENTS.md#customization-and-architecture-consistency), including a fresh inventory of all project instructions, skills, and custom agents against the final branch state.

## Pull request title and description

- Write the GitHub PR title in English and make it clearly describe the implementation.
- Write the entire PR description in English.
- Use the repository's [GitHub pull request template](../../../.github/PULL_REQUEST_TEMPLATE.md). If the hosting interface does not populate it automatically, copy its sections into the PR description.
- The description must contain these sections, in this order: `# Title`, `## Type`, `## Description`, `## Context and Motivation`, `## Personal data`, and `## AI Usage`.
- `# Title` is an H1 that repeats the descriptive implementation title. Under `## Type`, select exactly one of Feature, Fix, or Chore using a Markdown task-list checkbox.
- Replace all placeholders with truthful, specific information. Do not leave template instructions or empty sections in the final PR.

## AI usage disclosure

- Disclose every AI model used to plan, implement, review, or test the change when known. Use the exact model identifier if available; do not guess a model name.
- Describe the method used (for example, vibe coding, RPI, or open-spec) and how it was applied to this project. If none of these labels fits, explain the actual workflow in plain English.
- Summarize AI contributions and the human review or verification performed. Be factual, do not overstate validation, and do not include secrets or sensitive prompts.
- If model details are unavailable, say so explicitly and name only what is known; never fabricate usage details.

## Create and verify the PR

1. Ensure the description follows the required template and accurately reflects the branch diff.
2. Create the PR with `base: dev`, the current feature branch as `head`, and the English title and description. Use the available GitHub MCP pull-request creation tool when available; otherwise use the authenticated GitHub workflow already configured for the environment.
3. Verify the returned PR URL, base branch, head branch, title, and open state. Report the link and any checks that remain outstanding.
4. Do not merge the PR or deploy to production unless separately requested and authorized.
