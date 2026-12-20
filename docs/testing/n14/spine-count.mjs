// Read-only replay of the proposed N14 spine visibility rule (v0.4) on a real graph.
// Usage: node spine-count.mjs <graph.json>
import { readFileSync } from "node:fs";

const g = JSON.parse(readFileSync(process.argv[2], "utf8"));
const byId = new Map(g.nodes.map(n => [n.id, n]));
const children = new Map();
for (const n of g.nodes) if (n.parentId) {
  if (!children.has(n.parentId)) children.set(n.parentId, []);
  children.get(n.parentId).push(n.id);
}
const ancestors = id => { const out = []; let p = byId.get(id)?.parentId; while (p) { out.push(p); p = byId.get(p)?.parentId; } return out; };
const depth = id => ancestors(id).length;
const isContainer = id => children.has(id);

// Effective status: explicit parked/discarded ancestor overrides non-terminal descendants.
const terminal = new Set(["done", "parked", "discarded"]);
function effective(id) {
  const own = byId.get(id).status;
  if (own && terminal.has(own) && own !== "done") return own;
  for (const a of ancestors(id)) {
    const s = byId.get(a).status;
    if (s === "parked" || s === "discarded") return own === "done" ? "done" : s;
  }
  return own;
}
// Container roll-up (PRD 5.3.1): active > blocked > todo > done > parked > discarded.
const rolled = new Map();
function rollup(id) {
  if (rolled.has(id)) return rolled.get(id);
  const n = byId.get(id);
  let s = n.status;
  if (!s && isContainer(id)) {
    const kids = children.get(id).map(rollup);
    s = ["active", "blocked", "todo", "done", "parked", "discarded"].find(x => kids.includes(x));
  }
  rolled.set(id, s);
  return s;
}
const shelved = id => ["parked", "discarded"].includes(effective(id)) || ["parked", "discarded"].includes(rollup(id));

// Effective decisions: not replaced by another decision.
const replaced = new Set((g.records ?? []).filter(r => r.replaces).map(r => r.replaces));
const decisions = (g.records ?? []).filter(r => r.type === "decision" && !replaced.has(r.id));

// 1. Base: thinking-type nodes.
const visible = new Set(g.nodes.filter(n => n.type !== "task").map(n => n.id));
// 2. Shelved routes: always keep an entry. A shelved container becomes a collapsed card.
for (const n of g.nodes) if (shelved(n.id)) visible.add(n.id);
// 3. Ancestor closure.
for (const id of [...visible]) for (const a of ancestors(id)) visible.add(a);
// 4. Collapse shelved containers: hide their descendants.
const collapsed = new Set([...visible].filter(id => isContainer(id) && shelved(id) && !ancestors(id).some(a => shelved(a) && isContainer(a))));
for (const c of collapsed) {
  const stack = [...(children.get(c) ?? [])];
  while (stack.length) { const x = stack.pop(); visible.delete(x); stack.push(...(children.get(x) ?? [])); }
}
// 5. Every effective decision needs at least one visible carrier.
let added = 0, badgeOnly = 0;
for (const d of decisions) {
  const ids = d.targets.map(t => t.nodeId).filter(id => byId.has(id));
  if (ids.some(id => visible.has(id))) { badgeOnly++; continue; }
  const min = Math.min(...ids.map(depth));
  for (const id of ids.filter(i => depth(i) === min)) { visible.add(id); for (const a of ancestors(id)) visible.add(a); added++; }
}
// 6. Nodes created by a directly attributed implementation group of an effective decision.
const effIds = new Set(decisions.map(d => d.id));
let groupAdded = 0;
for (const app of g.applications ?? []) for (const grp of app.groups ?? [])
  if (grp.recordIds.some(id => effIds.has(id))) for (const t of grp.addedTargets ?? [])
    if (byId.has(t.nodeId) && !visible.has(t.nodeId)) { visible.add(t.nodeId); groupAdded++; }

const hiddenTasks = g.nodes.filter(n => !visible.has(n.id));
console.log(JSON.stringify({
  graph: g.id, total: g.nodes.length, visible: visible.size, hidden: hiddenTasks.length,
  collapsedShelvedContainers: [...collapsed],
  effectiveDecisions: decisions.length, decisionsCarriedByVisibleNode: badgeOnly,
  carriersAdded: added, groupAddedTargets: groupAdded,
  visibleTaskNodes: [...visible].filter(id => byId.get(id).type === "task")
}, null, 2));
