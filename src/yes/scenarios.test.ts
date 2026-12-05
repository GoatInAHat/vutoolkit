import { describe, expect, it } from "vitest";
import { compareDegreeScenarios, scenarioInputSchema } from "./scenarios.js";
import { yesOperations } from "./operations.js";

const s = "2027-spring", f = "2027-fall", next = "2028-spring";
const no = { kind: "all", items: [] };
const ref = (course: string) => ({ kind: "course", course });
const attempt = (course: string, term: string, state = "planned", credits = 3) => ({ course, term, state, credits });
const semester = (term: string) => ({ term, location: "campus", residence: "counts" });
const fixture = () => ({
  catalog: [
    { course: "CS 3251", prerequisite: no, offerings: { [s]: "listed", [f]: "listed" } },
    { course: "CS 4959", prerequisite: ref("CS 3251"), offerings: { [s]: "not-offered", [f]: "listed", [next]: "not-offered" } },
  ],
  scenarios: [{
    id: "campus", label: "Campus", target: f, minimumDegreeCredits: 4, requirementCoverage: "confirmed",
    terms: [semester(s), semester(f)],
    attempts: [attempt("CS 3251", "2026-fall", "failed"), attempt("CS 3251", s), attempt("CS 4959", f, "planned", 1)],
    buckets: [{ id: "seminar", label: "Seminar", courses: ["CS 4959"], verification: "confirmed", allocations: [{ course: "CS 4959", verification: "confirmed" }] }],
    residency: { minimumTerms: 2, lastTerms: 2 },
  }],
});
function model() {
  const input = fixture();
  input.scenarios[0]!.terms.unshift(semester("2026-fall"));
  return scenarioInputSchema.parse(input);
}
const run = (value: ReturnType<typeof model>) => compareDegreeScenarios(value).scenarios[0]!;
describe("degree.compare", () => {
  it("keeps a failed attempt separate and draws the actual retake-to-seminar link", () => {
    const actual = run(model());
    expect(actual.verdict).toBe("consistent");
    expect(actual.credits).toEqual({ earned: 0, projected: 4, possible: 4, minimum: 4 });
    expect(actual.edges).toEqual([{ source: "course:2027-spring:CS 3251", target: "course:2027-fall:CS 4959", relation: "prerequisite-reference" }]);
  });
  it("blocks the delayed retake with a concurrent strict prereq or a missing later offering", () => {
    const data = model();
    data.scenarios[0]!.attempts[1]!.term = f;
    expect(run(data).findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "prerequisite", severity: "blocked" })]));
    data.scenarios[0]!.target = next;
    data.scenarios[0]!.terms.push({ term: next, location: "campus", residence: "counts" });
    data.scenarios[0]!.attempts[2]!.term = next;
    expect(run(data).findings).toEqual(expect.arrayContaining([expect.objectContaining({ code: "not-offered", severity: "blocked" })]));
  });
  it("keeps annual patterns and their dependent courses conditional", () => {
    const data = model();
    data.catalog[0]!.offerings![s] = "typical";
    const actual = run(data);
    expect(actual.verdict).toBe("conditional");
    expect(actual.credits.projected).toBe(0);
    expect(actual.credits.possible).toBe(4);
  });
  it("does not count a placeholder or treat a six-credit block as an approved semester", () => {
    const data = model();
    const p = data.scenarios[0]!;
    p.terms[1] = { term: s, location: "abroad", residence: "counts", studyAwayApproval: "pending" };
    p.abroadMinimums.push({ term: s, minimumCredits: 12, disallowRetakes: true });
    p.attempts.splice(1, 1,
      { course: "FNTM 0915", term: s, credits: 12, state: "placeholder" },
      { course: "CHIN 1000", term: s, credits: 6, state: "planned", credentialCredit: "pending" });
    const actual = run(data);
    expect(actual.terms[1]).toMatchObject({ attempted: 6, possible: 6, residence: "does-not-count" });
    expect(actual.findings.some((x) => x.code === "abroad-minimum" && x.severity === "blocked")).toBe(true);
  });
  it("blocks retaking a mapped previously attempted VU course abroad", () => {
    const data = model();
    const p = data.scenarios[0]!;
    p.terms[1] = { term: s, location: "abroad", residence: "counts", studyAwayApproval: "confirmed" };
    p.abroadMinimums.push({ term: s, minimumCredits: 3, disallowRetakes: true });
    p.attempts[1] = { course: "CIEE 1000", term: s, credits: 3, state: "planned", equivalency: { course: "CS 3251", verification: "confirmed" } };
    expect(run(data).findings.some((x) => x.code === "abroad-retake")).toBe(true);
  });
  it("does not double count a completed course across exclusive allocations", () => {
    const data = model();
    const p = data.scenarios[0]!;
    p.buckets[0]!.exclusiveGroup = "major";
    p.buckets.push({ ...p.buckets[0]!, id: "depth" });
    expect(run(data).findings.some((x) => x.code === "double-count")).toBe(true);
    expect(run(data).credits.projected).toBe(4);
  });
  it("does not assume earlier campus semesters count toward a newly entered college", () => {
    const data = model();
    const p = data.scenarios[0]!;
    p.residency = { minimumTerms: 3, lastTerms: 2 };
    p.terms[0]!.residence = "pending";
    expect(run(data).findings.some((x) => x.code === "residency" && x.severity === "pending")).toBe(true);
  });
  it("exports the strict adapter schema and normalizes human-entered course codes", () => {
    expect(() => scenarioInputSchema.toJSONSchema()).not.toThrow();
    const data = model();
    data.scenarios[0]!.attempts[1]!.course = "cs-3251";
    expect(run(data).verdict).toBe("consistent");
  });
  it("can compare two programs with distinct requirements through the registered operation", async () => {
    const data = model();
    const p = data.scenarios[0]!;
    const alt = { ...p, id: "transfer", label: "Transfer before going abroad", requirementCoverage: "pending" as const,
      minimumDegreeCredits: 3, attempts: p.attempts.slice(0, 2), buckets: [],
      gates: [{ label: "Written transfer credit approval", state: "pending" as const }] };
    data.scenarios.push(alt);
    const op = yesOperations.find((x) => x.name === "degree.compare")!;
    const value = await op.handler(data as never, {} as never);
    const result = op.output!.parse(value) as ReturnType<typeof compareDegreeScenarios>;
    expect(result.authority).toBe("caller-model");
    expect(result.scenarios.map((x) => x.verdict)).toEqual(["consistent", "conditional"]);
  });
  it("allows concurrent corequisites and a completed OR alternative", () => {
    const data = model();
    data.catalog[0]!.corequisite = { kind: "any", items: [ref("MATH 1301") as never, ref("MATH 2200") as never] };
    data.catalog.push({ course: "MATH 1301", corequisite: { kind: "course", course: "CS 3251" }, prerequisite: { kind: "all", items: [] }, offerings: { [s]: "listed" } });
    data.scenarios[0]!.attempts.push({ course: "MATH 1301", state: "planned", credits: 4, term: s });
    expect(run(data).verdict).toBe("consistent");
  });
});
