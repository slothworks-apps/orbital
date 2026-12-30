---
id: orbital-runs-agents-of-other-companies
title: Orbital runs agents of other companies, each as its own program
type: adr
status: in-force
domain: sessions
related:
  - why-orbital
  - 2026-12-29-more-than-one-ai-provider-design
  - a-provider-is-a-driver-under-one-runner
  - orbitals-own-questions-go-to-the-sessions-provider
tags:
  - principles
  - providers
---
# Orbital runs agents of other companies, each as its own program

Orbital was made for Claude Code. People combine agents by what each is good at:
pictures by one, code by another. The sessions then run in several programs, and
keeping track of them costs the attention Orbital exists to save. They need one place
to see them all.

## Decision

A session can run on another company's agent, beside those of Claude. This is where it
ends:

- **The agent's own program and account.** Orbital runs the CLI the user installed, with
  the login and plan the user has there.
- **One provider per session,** chosen when it starts, for as long as it lives. Work
  goes to another agent by starting another session.
- **No prices or accounts of Orbital's own.** It sells no access and stands between
  nobody and their provider. A cost it shows is an estimate from the provider's public
  prices.
- **The user picks the provider.** Orbital does not.
- **What an agent lacks is not drawn.** No greyed-out button, no imitation.

Claude stays the default. The others are off until switched on.

## Ruled out

- **Claude only.** The map would show a part of what runs, and the rest would be
  followed by hand.
- **A router that picks the agent or model for a task.** It would decide for the user
  whose plan is spent and who gets the code.
- **Calling the companies' model APIs with an agent of our own.** See
  `a-provider-is-a-driver-under-one-runner`.
- **Only what all agents have in common.** Claude's sessions would lose what they do now.

## Consequence

- Each agent is a driver to keep up with as its program changes.
- A feature is asked for each provider whether that agent can do it, and a missing one
  is an answer, not a bug.
- An agent without a program that others can run has no place here.
