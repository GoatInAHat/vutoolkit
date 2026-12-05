import { z } from "zod";
import { prerequisiteSchema } from "./schemas.js";
import type { RequirementExpression } from "./planner.js";

const term = z.string().regex(/^20\d{2}-(spring|summer|fall)$/);
const course = z.string().trim().min(1).max(32);
const canonicalCourse = (code: string) => code.trim().toUpperCase().replace(/[ -]+/g, " ");
const label = z.string().trim().min(1).max(160);
const credits = z.number().min(0).max(200).multipleOf(0.25);
const verification = z.enum(["confirmed", "pending"]);
const offering = z.enum(["listed", "typical", "unknown", "not-offered"]);
const source = z.string().url().optional();

const rule = z.object({
  course, prerequisite: prerequisiteSchema.optional(), corequisite: prerequisiteSchema.optional(),
  offerings: z.record(term, offering).optional(), source,
});
const attempt = z.object({
  course, term, credits,
  state: z.enum(["earned", "failed", "in-progress", "planned", "placeholder"]),
  equivalency: z.object({ course, verification, source }).optional(),
  credentialCredit: verification.optional(),
});
const bucket = z.object({
  id: label, label, minimumCredits: credits.optional(), minimumCourses: z.number().int().positive().max(40).optional(),
  courses: z.array(course).max(60).optional(), exclusiveGroup: label.optional(),
  // Credit allocation is caller-provided, not inferred from the academic label.
  allocations: z.array(z.object({ course, verification })).max(60).default([]),
  verification, source,
}).refine((b) => b.minimumCredits !== undefined || b.minimumCourses !== undefined || b.courses?.length, "Supply a credit, count or course requirement.");
const occurrence = z.object({
  term, location: z.enum(["campus", "abroad", "other"]), studyAwayApproval: verification.optional(),
  residence: z.enum(["counts", "pending", "does-not-count"]).default("pending"),
  maxCredits: credits.optional(), source,
});
const plan = z.object({
  id: label, label, target: term, minimumDegreeCredits: credits,
  // Mark this pending unless the requirements are independently complete for this program/catalog year.
  requirementCoverage: verification.default("pending"),
  terms: z.array(occurrence).min(1).max(24),
  attempts: z.array(attempt).max(160),
  buckets: z.array(bucket).max(40),
  gates: z.array(z.object({ label, state: z.enum(["confirmed", "pending", "denied"]), source })).max(35).default([]),
  abroadMinimums: z.array(z.object({ term, minimumCredits: credits, disallowRetakes: z.boolean().default(true), source })).max(12).default([]),
  residency: z.object({ minimumTerms: z.number().int().min(0).max(20), lastTerms: z.number().int().min(0).max(20), source }).optional(),
});
export const scenarioInputSchema = z.object({
  basedOn: label.optional(),
  catalog: z.array(rule).max(250),
  scenarios: z.array(plan).min(1).max(8),
});
type Input = z.infer<typeof scenarioInputSchema>;
type Attempt = z.infer<typeof attempt>;
type Evidence = "confirmed" | "projected" | "pending" | "missing";
type Finding = { severity: "blocked" | "pending"; code: string; message: string; term?: string; course?: string };
const score: Record<Evidence, number> = { missing: 0, pending: 1, projected: 2, confirmed: 3 };
const descending = (a: Evidence, b: Evidence) => score[b] - score[a];
const order = (s: string) => Number(s.slice(0, 4)) * 3 + ["spring", "summer", "fall"].indexOf(s.slice(5));
const compare = (a: string, b: string) => order(a) - order(b);
function index<T>(items: T[], key: (x: T) => string, what: string) {
  const rows = new Map(items.map((item) => [key(item), item]));
  if (rows.size !== items.length) throw new Error(`Duplicate ${what}.`);
  return rows;
}
function expression(e: RequirementExpression, get: (code: string) => Evidence): Evidence {
  if (e.kind === "course") return get(canonicalCourse(e.course));
  if (e.kind === "unknown") return "pending";
  const results = e.items.map((child) => expression(child, get)).sort(descending);
  return e.kind === "any" ? results[0] ?? "missing" : results.at(-1) ?? "confirmed";
}
const reference = (a: Attempt) => a.equivalency?.course ?? a.course;
// Only explicit credits count. Failed attempts and administrative placeholders never earn credits.
function base(a: Attempt): Evidence {
  if (a.state === "failed" || a.state === "placeholder") return "missing";
  if (a.equivalency?.verification === "pending" || a.credentialCredit === "pending") return "pending";
  if (a.state === "earned") return "confirmed";
  return "projected";
}
function expressionCourses(e?: RequirementExpression): string[] {
  if (!e || e.kind === "unknown") return [];
  return e.kind === "course" ? [canonicalCourse(e.course)] : e.items.flatMap(expressionCourses);
}

export function compareDegreeScenarios(raw: Input) {
  // Normalize in the engine, not with a Zod transform: the OpenClaw adapter
  // must be able to export the input to JSON Schema in strict mode.
  const input: Input = {
    ...raw,
    catalog: raw.catalog.map((c) => ({ ...c, course: canonicalCourse(c.course) })),
    scenarios: raw.scenarios.map((p) => ({
      ...p,
      attempts: p.attempts.map((a) => ({
        ...a, course: canonicalCourse(a.course),
        equivalency: a.equivalency && { ...a.equivalency, course: canonicalCourse(a.equivalency.course) },
      })),
      buckets: p.buckets.map((b) => ({
        ...b, courses: b.courses?.map(canonicalCourse),
        allocations: b.allocations.map((a) => ({ ...a, course: canonicalCourse(a.course) })),
      })),
    })),
  };
  const catalog = index(input.catalog, (c) => c.course, "catalog course");
  index(input.scenarios, (s) => s.id, "scenario ID");
  return {
    basedOn: input.basedOn, authority: "caller-model" as const,
    note: "Read-only comparison of supplied facts and rules, not an official YES audit, registration check or transfer approval.",
    scenarios: input.scenarios.map((p) => {
      const findings: Finding[] = [];
      const report = (severity: Finding["severity"], code: string, message: string, row?: Attempt) =>
        findings.push({ severity, code, message, ...(row ? { term: row.term, course: row.course } : {}) });
      const terms = index(p.terms, (t) => t.term, "scenario term");
      index(p.attempts, (a) => `${a.term}:${a.course}`, "same-term course attempt");
      index(p.buckets, (b) => b.id, "requirement ID");
      index(p.abroadMinimums, (a) => a.term, "study abroad rule term");
      for (const a of p.attempts) {
        if (!terms.has(a.term)) throw new Error(`Define term ${a.term} for ${a.course}.`);
        if (compare(a.term, p.target) > 0) report("blocked", "after-target", `${a.course} is after the target term.`, a);
      }
      for (const policy of p.abroadMinimums) if (terms.get(policy.term)?.location !== "abroad") throw new Error(`Study abroad rule needs an abroad term: ${policy.term}.`);
      for (const t of p.terms) if (t.location === "abroad" && compare(t.term, p.target) <= 0 && !p.abroadMinimums.some((a) => a.term === t.term)) report("pending", "abroad-policy", `No study abroad credit rule supplied for ${t.term}.`);
      if (p.requirementCoverage !== "confirmed") report("pending", "coverage", "Completeness of the supplied program requirements is not verified.");
      for (const gate of p.gates) if (gate.state !== "confirmed") report(gate.state === "denied" ? "blocked" : "pending", "approval", gate.label);

      const chronological = [...p.attempts].sort((a, b) => compare(a.term, b.term) || a.course.localeCompare(b.course));
      const model = chronological.map((a) => {
        const c = catalog.get(a.course);
        const scheduled = a.state === "planned" || a.state === "in-progress";
        const listed = c?.offerings?.[a.term];
        let usable = base(a);
        if (scheduled && a.state !== "in-progress" && terms.get(a.term)?.location !== "abroad" && listed !== "listed") {
          if (listed === "not-offered") { report("blocked", "not-offered", `${a.course} is marked not offered in ${a.term}.`, a); usable = "missing"; }
          else { report("pending", "offering", `${a.course} has no verified offering for ${a.term}.`, a); usable = "pending"; }
        }
        if (scheduled && a.state !== "in-progress" && !c?.prerequisite && terms.get(a.term)?.location !== "abroad") {
          report("pending", "prerequisite-unknown", `No prerequisite rule supplied for ${a.course}.`, a);
          if (usable !== "missing") usable = "pending";
        }
        if (a.equivalency?.verification === "pending" || a.credentialCredit === "pending") report("pending", "credit-approval", `Credit or equivalency is unconfirmed for ${a.course}.`, a);
        if (scheduled && terms.get(a.term)?.location === "abroad") {
          const hasCredit = a.credentialCredit === "confirmed" || a.equivalency?.verification === "confirmed";
          if (terms.get(a.term)?.studyAwayApproval !== "confirmed" || !hasCredit) {
            if (usable !== "missing") usable = "pending";
          }
          if (!hasCredit && a.credentialCredit !== "pending" && a.equivalency?.verification !== "pending") {
            report("pending", "credit-approval", `No Vanderbilt credit approval supplied for ${a.course}.`, a);
          }
        }
        const abroad = p.abroadMinimums.find((x) => x.term === a.term);
        if (abroad?.disallowRetakes && scheduled && chronological.some((old) => compare(old.term, a.term) < 0 && old.state !== "placeholder" && [a.course, reference(a)].some((code) => code === old.course || code === reference(old)))) {
          if (a.equivalency?.verification === "pending") report("pending", "possible-abroad-retake", `Pending equivalency for ${a.course} may conflict with the supplied abroad retake rule.`, a);
          else { report("blocked", "abroad-retake", `${a.course} repeats a previously attempted course abroad.`, a); usable = "missing"; }
        }
        return { ...a, effectiveCourse: reference(a), evidence: usable, prerequisite: c?.prerequisite, corequisite: c?.corequisite, source: c?.source };
      });
      const candidates = (code: string, boundary: string, sameTerm: boolean, self?: typeof model[number]) =>
        model.filter((x) => x !== self && x.effectiveCourse === code && (sameTerm ? compare(x.term, boundary) <= 0 : compare(x.term, boundary) < 0));
      const best = (rows: typeof model): Evidence => rows.map((a) => a.evidence).sort(descending)[0] ?? "missing";
      // Monotonic fixed point: propagate unusable feeders, allowing explicitly labeled
      // same-term mutual corequisites but never a same-term strict prerequisite.
      for (let pass = 0; pass < model.length; pass++) {
        let changed = false;
        for (const row of model) if (row.state === "planned" && row.evidence !== "missing") {
          for (const [e, sameTerm] of [[row.prerequisite, false], [row.corequisite, true]] as const) if (e) {
            const result = expression(e, (code) => best(candidates(code, row.term, sameTerm, row)));
            if (score[result] < score[row.evidence]) { row.evidence = result; changed = true; }
          }
        }
        if (!changed) break;
      }
      for (const row of model) if (row.state === "planned") {
        for (const [e, sameTerm] of [[row.prerequisite, false], [row.corequisite, true]] as const) if (e) {
          const result = expression(e, (code) => best(candidates(code, row.term, sameTerm, row)));
          if (score[result] < score.projected) report(result === "missing" ? "blocked" : "pending", sameTerm ? "corequisite" : "prerequisite", `${row.course}: ${sameTerm ? "corequisite" : "prerequisite"} ${result === "missing" ? "not met" : "unverified"} in ${row.term}.`, row);
        }
      }
      const uniqueCredit = (rows: typeof model) => {
        const selected = new Map<string, typeof model[number]>();
        for (const row of rows) {
          if (row.evidence === "missing" || !row.credits) continue;
          const previous = selected.get(row.effectiveCourse);
          if (!previous || score[row.evidence] > score[previous.evidence] || (row.evidence === previous.evidence && row.credits > previous.credits)) selected.set(row.effectiveCourse, row);
        }
        return [...selected.values()];
      };
      const sum = (rows: typeof model) => rows.reduce((n, a) => n + a.credits, 0);
      const inTime = model.filter((a) => compare(a.term, p.target) <= 0);
      const load = p.terms.filter((t) => compare(t.term, p.target) <= 0).sort((a, b) => compare(a.term, b.term)).map((t) => {
        const rows = inTime.filter((a) => a.term === t.term);
        const attempted = sum(rows.filter((a) => a.state !== "placeholder"));
        const rowCredits = uniqueCredit(rows);
        const validated = sum(rowCredits.filter((a) => score[a.evidence] >= score.projected));
        const possible = sum(rowCredits);
        if (t.maxCredits !== undefined && attempted > t.maxCredits) report("blocked", "term-load", `${t.term}: ${attempted} credits exceed the supplied ${t.maxCredits}-credit limit.`);
        const policy = p.abroadMinimums.find((a) => a.term === t.term);
        let residence = t.residence;
        if (policy) {
          if (possible < policy.minimumCredits) report("blocked", "abroad-minimum", `${t.term}: only ${possible} modeled credits versus the ${policy.minimumCredits} required abroad.`);
          else if (validated < policy.minimumCredits) report("pending", "abroad-minimum", `${t.term}: ${policy.minimumCredits} credits abroad depend on approvals or unverified courses.`);
          if (t.studyAwayApproval !== "confirmed") report("pending", "abroad-approval", `Study abroad is not confirmed for ${t.term}.`);
          if (residence === "counts" && (validated < policy.minimumCredits || t.studyAwayApproval !== "confirmed")) residence = possible < policy.minimumCredits ? "does-not-count" : "pending";
        }
        return { ...t, residence, attempted, validated, possible, courses: rows.filter((a) => a.state !== "placeholder").map((a) => a.course) };
      });
      const degree = uniqueCredit(inTime);
      const earned = sum(degree.filter((a) => a.evidence === "confirmed"));
      const projected = sum(degree.filter((a) => score[a.evidence] >= score.projected));
      const possible = sum(degree);
      if (possible < p.minimumDegreeCredits) report("blocked", "degree-credits", `${possible} modeled degree credits versus the ${p.minimumDegreeCredits} required.`);
      else if (projected < p.minimumDegreeCredits) report("pending", "degree-credits", `${p.minimumDegreeCredits} degree credits depend on unverified credit or courses.`);
      const allocated = new Map<string, number>();
      for (const b of p.buckets) if (b.exclusiveGroup) for (const code of new Set(b.allocations.map((a) => a.course))) {
        const key = JSON.stringify([b.exclusiveGroup, code]);
        allocated.set(key, (allocated.get(key) ?? 0) + 1);
      }
      const requirements = p.buckets.map((b) => {
        index(b.allocations, (a) => a.course, "requirement allocation");
        const rows = b.allocations.flatMap((allocation) => {
          const old = degree.find((a) => a.effectiveCourse === allocation.course);
          if (!old) return [];
          if (b.exclusiveGroup && (allocated.get(JSON.stringify([b.exclusiveGroup, allocation.course])) ?? 0) > 1) {
            report("blocked", "double-count", `${allocation.course} is allocated twice in ${b.exclusiveGroup}.`);
            return [];
          }
          return [{ ...old, evidence: b.verification === "pending" || allocation.verification === "pending" ? "pending" as const : old.evidence }];
        });
        const satisfies = (rows: typeof model) => sum(rows) >= (b.minimumCredits ?? 0) && rows.length >= (b.minimumCourses ?? 0) && (b.courses ?? []).every((c) => rows.some((a) => a.effectiveCourse === c));
        const good = rows.filter((a) => score[a.evidence] >= score.projected);
        const state: Evidence = satisfies(rows.filter((a) => a.evidence === "confirmed")) ? "confirmed" : satisfies(good) ? "projected" : satisfies(rows) ? "pending" : "missing";
        if (score[state] < score.projected) report(state === "missing" && b.verification === "confirmed" ? "blocked" : "pending", "requirement", `${b.label}: ${state === "missing" ? "not covered by supplied allocations" : "depends on unconfirmed credit"}.`);
        return { id: b.id, label: b.label, state, source: b.source, verifiedCredits: sum(good), possibleCredits: sum(rows), courses: rows.map((a) => a.effectiveCourse) };
      });
      if (p.residency) {
        const regular = load.filter((t) => !t.term.endsWith("-summer"));
        const yes = regular.filter((t) => t.residence === "counts").length;
        const maybe = regular.filter((t) => t.residence !== "does-not-count").length;
        const last = Array.from({ length: p.residency.lastTerms }, (_, i) => {
          const year = Number(p.target.slice(0, 4));
          const n = year * 2 + Number(p.target.endsWith("-fall")) - i;
          return regular.find((t) => t.term === `${Math.floor(n / 2)}-${n % 2 ? "fall" : "spring"}`);
        });
        const minimum = p.residency.minimumTerms;
        if (maybe < minimum || last.some((t) => t?.residence === "does-not-count")) report("blocked", "residency", "The supplied terms do not meet the residency rule by the target.");
        else if (yes < minimum || last.some((t) => t?.residence !== "counts")) report("pending", "residency", "Residency depends on unverified or missing regular-term status.");
      } else report("pending", "residency-rule", "No program residency rule supplied.");

      const id = (a: Attempt) => `course:${a.term}:${a.course}`;
      const edges = inTime.flatMap((a) => [[a.prerequisite, false], [a.corequisite, true]].flatMap(([e, same]) =>
        [...new Set(expressionCourses(e as RequirementExpression | undefined))].flatMap((code) => {
          const rows = candidates(code, a.term, Boolean(same), a).filter((b) => b.evidence !== "missing");
          return (rows.length ? rows.map(id) : [`missing:${code}`]).map((from) => ({ source: from, target: id(a), relation: same ? "corequisite-reference" : "prerequisite-reference" }));
        })));
      const missing = [...new Set(edges.map((e) => e.source).filter((a) => a.startsWith("missing:")))];
      const nodes = [
        ...inTime.map((a) => ({ id: id(a), label: a.course, state: a.evidence, term: a.term, attemptState: a.state, prerequisite: a.prerequisite, corequisite: a.corequisite, source: a.source })),
        ...missing.map((key) => ({ id: key, label: key.slice(8), state: "missing" as const })),
      ];
      return { id: p.id, label: p.label, target: p.target,
        verdict: findings.some((f) => f.severity === "blocked") ? "blocked" : findings.length ? "conditional" : "consistent",
        credits: { earned, projected, possible, minimum: p.minimumDegreeCredits },
        terms: load, requirements, gates: p.gates, abroadMinimums: p.abroadMinimums, residency: p.residency, findings, nodes, edges };
    }),
  };
}
