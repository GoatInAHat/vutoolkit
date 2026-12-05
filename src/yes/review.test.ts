import { describe, expect, it } from "vitest";
import { officialAuditGraph } from "./audit-graph.js";
import { scheduleInputSchema } from "./schemas.js";

describe("independent release review", () => {
  it("preserves unknown official counts instead of inventing zero requirements", () => {
    const graph = officialAuditGraph({ source: "live", fetchedAt: "synthetic", plannerCourses: [], audits: [{ reportSequence: 1,
      requirementGroups: [{ entrySequence: 1, name: "Unspecified remaining count", requirements: [] }] }] });
    const group = graph.nodes.find((node) => node.kind === "group");
    expect(group?.coursesNeeded).toBeUndefined();
    expect(group?.unitsNeeded).toBeUndefined();
  });
  it("rejects inverted break windows at the operation boundary", () => {
    expect(scheduleInputSchema.safeParse({ sections: [], blockedTimes: [{ days: ["M"], start: 800, end: 700 }] }).success).toBe(false);
  });
});

it("preserves distinct attempts and uses earned transfer credit without promoting a what-if", () => {
  const rows = [
    { subject: "CS", catalogNumber: "2201", courseId: 1, termTaken: "Fall", grade: "", unitsEarned: 3 },
    { subject: "CS", catalogNumber: "2201", courseId: 1, termTaken: "Spring", grade: "B", unitsEarned: 3 },
    { subject: "CHEM", catalogNumber: "1000", courseId: 2, grade: "T", unitsEarned: 3 },
    { subject: "CS", catalogNumber: "3251", courseId: 3, grade: "A", unitsEarned: 3, whatIf: true },
  ];
  const graph = officialAuditGraph({ source: "live", fetchedAt: "synthetic", plannerCourses: [], audits: [{ reportSequence: 1,
    requirementGroups: [{ entrySequence: 1, coursesUsedToSatisfy: rows }] }] });
  expect(graph.nodes.find((n) => n.id === "course:1")).toMatchObject({ state: "completed", metadata: { attempts: [{ state: "in-progress" }, { state: "completed" }] } });
  expect(graph.nodes.find((n) => n.id === "course:2")?.state).toBe("completed");
  expect(graph.nodes.find((n) => n.id === "course:3")?.state).toBe("what-if");
});
