# Comparing academic plans

VUToolkit has three different jobs. `degree.audit` and `degree.graph` read the existing official YES audit; they do not regenerate it. `planner.graph` expands and ranks supplied prerequisite paths. `degree.compare` checks one or more **dated, caller-supplied plans**, using no session, network access, or enrollment writes.

In **Degree planner > Compare degree scenarios**, load the synthetic example or paste a model from your agent. The results include a term timeline, an explorable progression graph, credit allocations, and findings for each plan. The CLI and MCP return the same model output:

```sh
vutoolkit degree.compare --json "$(cat docs/examples/degree-compare.json)"
```

## Build and check a model

1. Use the latest official YES record and audit, keeping the generated-on date. Mark a failed attempt, a class awaiting a grade, and an administrative study-away placeholder separately. The saved audit can provisionally count all three differently from earned credit.
2. Build independent scenarios against each program's catalog year. List every regular term that matters for residency, including earlier terms with uncertain status. Use `YYYY-spring`, `YYYY-summer`, or `YYYY-fall` and give each scenario its own target, degree minimum, residency rules, and unresolved approvals.
3. Supply exact prerequisite and corequisite expressions. `{"kind":"all","items":[]}` means explicitly no prerequisite. Omitting the rule is not the same. Distinguish a live listed section, a usual term, an unknown offering, and a confirmed non-offering. The scenario checks terms, not within-term modules, minimum grades, seats, or weekly meeting conflicts; use `courses.sections` and `scheduler.solve` for the last two.
4. Enter each known requirement bucket and explicitly allocate its eligible courses. This supports required courses, counts, credits, and non-overlap via `exclusiveGroup`. A planned course is never treated as earned. Unconfirmed mappings stay pending; credits do not double-count across repeated course codes in the degree total. Unusually repeatable special topics or approved split allocations require separate reviewed models.
5. For study abroad, use Vanderbilt-equivalent credits, not provider sticker credits. Confirm both the program and the individual courses; add the minimum-credit rule and whether retakes are prohibited. Explicitly keep virtual placeholders out of earned credit.
6. For transfer, get an official what-if audit or an adviser-approved requirement map separately. Add program and residency decisions as approval gates until verified. Do not mark the model's requirement coverage confirmed without that evidence. No institutional result is issued by this tool.

**Verdicts:** `blocked` means the supplied sequence or rules rule it out; `conditional` means there are unresolved facts; `consistent` means no issues were found in the supplied model, assuming the planned courses are passed. None is a guarantee of graduation. Outputs include strict versus concurrent prerequisite references and retain the supplied AND/OR logic. The sample fixture has no private record data.
