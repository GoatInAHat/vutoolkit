import { useCallback, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { DegreeCanvas, type RunOperation } from "./Planner"

type CourseNode = { id: string; label: string; term?: string; state: string }
type Edge = { source: string; target: string; relation: string }
type Scenario = {
  id: string; label: string; target: string; verdict: string;
  credits: { earned: number; projected: number; possible: number; minimum: number };
  terms: { term: string; location: string; residence: string; attempted: number; courses: string[] }[];
  findings: { code: string; severity: string; message: string }[];
  requirements: { id: string; label: string; state: string; courses: string[] }[];
  nodes: CourseNode[]; edges: Edge[];
}
const term = "2027-spring"
const intro = { kind: "all", items: [] }
const sample = {
  basedOn: "Synthetic example; course rules and credits are illustrative",
  catalog: [
    { course: "CS 2201", prerequisite: intro, offerings: { [term]: "listed", "2027-fall": "typical" } },
    { course: "CS 3251", prerequisite: { kind: "course", course: "CS 2201" }, offerings: { "2027-fall": "typical" } },
  ],
  scenarios: [
    {
      id: "campus", label: "Campus first", target: "2027-fall", minimumDegreeCredits: 6,
      terms: [{ term, location: "campus", residence: "counts" }, { term: "2027-fall", location: "campus", residence: "counts" }],
      attempts: [{ course: "CS 2201", term, credits: 3, state: "planned" }, { course: "CS 3251", term: "2027-fall", credits: 3, state: "planned" }],
      buckets: [{ id: "core", label: "Sample core", verification: "confirmed", courses: ["CS 3251"], allocations: [{ course: "CS 3251", verification: "confirmed" }] }],
      residency: { minimumTerms: 2, lastTerms: 2 },
    },
    {
      id: "abroad", label: "Study abroad first", target: "2027-fall", minimumDegreeCredits: 6,
      terms: [{ term, location: "abroad", studyAwayApproval: "pending", residence: "pending" }, { term: "2027-fall", location: "campus", residence: "counts" }],
      attempts: [{ course: "CHIN 1000", term, credits: 6, state: "planned", credentialCredit: "pending" }, { course: "CS 3251", term: "2027-fall", credits: 3, state: "planned" }],
      buckets: [{ id: "core", label: "Sample core", verification: "confirmed", courses: ["CS 3251"], allocations: [{ course: "CS 3251", verification: "confirmed" }] }],
      abroadMinimums: [{ term, minimumCredits: 12 }], residency: { minimumTerms: 2, lastTerms: 2 },
    },
  ],
}
export function ScenarioCompare({ run }: { run: RunOperation }) {
  const [model, setModel] = useState("")
  const [result, setResult] = useState<{ note: string; basedOn?: string; scenarios: Scenario[] } | null>(null)
  const [openGraph, setOpenGraph] = useState<string | null>(null)
  const [selectedNode, setSelectedNode] = useState<string | null>(null)
  const chooseNode = useCallback((node: CourseNode) => setSelectedNode(`${node.label} · ${node.state}${node.term ? ` · ${node.term}` : ""}`), [])
  const displayedGraph = useMemo(() => {
    const plan = result?.scenarios.find((s) => s.id === openGraph)
    return plan ? { nodes: plan.nodes.map((n) => ({ ...n, kind: "course", description: n.term })), edges: plan.edges } : null
  }, [result, openGraph])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const compare = async () => {
    setResult(null)
    setOpenGraph(null)
    setSelectedNode(null)
    setError("")
    setBusy(true)
    try {
      setResult(await run("degree.compare", JSON.parse(model)))
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return <Card>
    <CardHeader>
      <CardTitle>Compare degree scenarios</CardTitle>
      <CardDescription>Compare semester plans for staying on campus, studying abroad, or changing schools. Plans are supplied by you or your agent; this does not request a new official YES audit.</CardDescription>
    </CardHeader>
    <CardContent className="space-y-4">
      <label className="block text-sm font-medium" htmlFor="scenario-input">Scenario model (JSON)</label>
      <textarea className="min-h-32 w-full rounded border bg-background p-3 font-mono text-sm" id="scenario-input" value={model} onChange={(e) => { setModel(e.target.value); setResult(null); setError("") }} placeholder="Load the example or paste a degree.compare model." disabled={busy} maxLength={250_000} />
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" disabled={busy} onClick={() => { setModel(JSON.stringify(sample, null, 2)); setResult(null); setError("") }}>Load synthetic example</Button>
        <Button disabled={busy || !model.trim()} onClick={compare}>{busy ? "Comparing…" : "Compare plans"}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      {result && <div className="space-y-3" aria-label="Scenario results">
        <p className="text-sm text-muted-foreground">{result.note} {result.basedOn}</p>
        <div className="grid gap-3 lg:grid-cols-2">
          {result.scenarios.map((plan) => {
            const labels = new Map(plan.nodes.map((n) => [n.id, n.term ? `${n.label} (${n.term})` : `${n.label} (missing from sequence)`]))
            const paths = new Map<string, string[]>()
            for (const edge of plan.edges) paths.set(edge.target, [...(paths.get(edge.target) ?? []), `${labels.get(edge.source) ?? edge.source} · ${edge.relation === "corequisite-reference" ? "corequisite" : "prerequisite"}`])
            return <section className="space-y-3 rounded border p-3 text-sm" key={plan.id}>
              <h3 className="font-semibold">{plan.label} <Badge variant="outline">{plan.verdict}</Badge></h3>
              <p>Target {plan.target} · {plan.credits.earned} earned · {plan.credits.projected} projected including earned · {plan.credits.possible} possible including pending · {plan.credits.minimum} required</p>
              <ol className="space-y-2" aria-label={`${plan.label} semester timeline`}>
                {plan.terms.map((t) => <li key={t.term} className="border-l-2 pl-3"><strong>{t.term}</strong> · {t.location} · {t.attempted} listed credits · residence: {t.residence}
                  <p>{t.courses.join(", ") || "No courses entered"}</p></li>)}
              </ol>
              <Button size="sm" variant="outline" aria-expanded={openGraph === plan.id} onClick={() => { setSelectedNode(null); setOpenGraph(openGraph === plan.id ? null : plan.id) }}>{openGraph === plan.id ? "Hide progression graph" : "Show progression graph"}</Button>
              <details><summary>Course progression and requirement allocations</summary>
                <p className="my-2 text-muted-foreground">The edges show references, not an instruction to take every alternative. The model retains the underlying AND/OR rules.</p>
                <ul className="list-disc space-y-1 pl-5">{[...paths].map(([target, links]) => <li key={target}>{labels.get(target)} ← {links.join("; ")}</li>)}</ul>
                <ul className="mt-2 list-disc space-y-1 pl-5">{plan.requirements.map((b) => <li key={b.id}>{b.label}: {b.state} ({b.courses.join(", ") || "none allocated"})</li>)}</ul>
              </details>
              {plan.findings.length > 0 && <ul className="list-disc space-y-1 pl-5">{plan.findings.map((f, i) => <li key={i}><strong>{f.severity}:</strong> {f.message}</li>)}</ul>}
            </section>
          })}
        </div>
        {displayedGraph && <div>
          <h3 className="mb-2 font-semibold">{result.scenarios.find((s) => s.id === openGraph)?.label} progression graph</h3>
          <p className="mb-2 text-sm text-muted-foreground">Green: earned. Blue: projected. Amber: pending. Red: missing. The graph shows candidate prerequisites, not proof that all are required.</p>
          <DegreeCanvas graph={displayedGraph} onSelect={chooseNode} />
          {selectedNode && <p role="status" className="mt-2 text-sm">{selectedNode}</p>}
        </div>}
      </div>}
    </CardContent>
  </Card>
}
