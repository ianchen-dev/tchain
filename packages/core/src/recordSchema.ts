import { z } from "zod";

const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/);
const text = z.string().max(1000).regex(/\S/);
const timestamp = z.iso.datetime({ offset: true });
const date = z.union([z.string().regex(/^\d{4}(-(0[1-9]|1[0-2]))?$/), z.iso.date(), timestamp]);
const nodeId = z.string().regex(/^[A-Za-z][A-Za-z0-9_-]{0,39}$/);
const indices = z.array(z.number().int().nonnegative()).min(1);
const target = z.strictObject({ nodeId, subtree: z.boolean().optional() });
const savedTarget = target.extend({ title: z.string().min(1), deleted: z.literal(true).optional() });
const common = {
  statement: text,
  source: z.enum(["owner", "agent", "reported", "test", "document", "estimate"]),
  occurredAt: date.optional(),
  learnedAt: date.optional()
};
const basis = {
  type: z.literal("basis"),
  kind: z.enum(["estimate", "reported", "measured", "document"]),
  explains: z.array(key).min(1).optional()
};
const decision = {
  type: z.literal("decision"),
  topic: text,
  scope: text,
  choice: z.enum(["accept", "reject"]),
  needsChanges: z.boolean(),
  basedOn: z.array(key).min(1).optional(),
  replaces: key.optional(),
  reason: text.optional(),
  reconsiderWhen: text.optional()
};
const observation = {
  type: z.literal("observation"),
  decisionId: key,
  coverage: text,
  result: z.enum(["passed", "failed", "insufficient"]),
  evidence: z.strictObject({ path: text, revision: text, observedAt: timestamp })
};
const draft = { key, ...common, targets: z.array(target).min(1) };
const group = {
  kind: z.enum(["required", "optional"]),
  goal: text,
  source: z.enum(["agent", "owner"]).optional(),
  recordIds: z.array(key).min(1),
  opIndices: indices
};
export const RecordPlanSchema = z.strictObject({
  requestId: key,
  records: z.array(z.discriminatedUnion("type", [
    z.strictObject({ ...draft, ...basis }),
    z.strictObject({ ...draft, ...decision }),
    z.strictObject({ ...draft, ...observation })
  ])),
  groups: z.array(z.strictObject({ key, ...group }))
});
export type RecordPlan = z.infer<typeof RecordPlanSchema>;
export type RecordDraft = RecordPlan["records"][number];

const saved = { id: key, ...common, targets: z.array(savedTarget).min(1), recordedAt: timestamp };
export const GraphRecordSchema = z.discriminatedUnion("type", [
  z.strictObject({ ...saved, ...basis }),
  z.strictObject({ ...saved, ...decision, requiredGroups: z.array(z.strictObject({
    id: key, goal: text, recordIds: z.array(key).min(1)
  })) }),
  z.strictObject({ ...saved, ...observation })
]);
export type GraphRecord = z.infer<typeof GraphRecordSchema>;
export type DecisionRecord = Extract<GraphRecord, { type: "decision" }>;

const status = z.enum(["todo", "active", "blocked", "done", "parked", "discarded"]);

export const StatusChangeSchema = z.strictObject({
  nodeId,
  from: status.optional(),
  to: status.optional()
});
export type StatusChange = z.infer<typeof StatusChangeSchema>;

export const ChangeEffectSchema = z.strictObject({
  addedNodeIds: z.array(nodeId),
  removedNodeIds: z.array(nodeId),
  addedEdgeKeys: z.array(z.string().min(1)),
  removedEdgeKeys: z.array(z.string().min(1)),
  statusChanges: z.array(StatusChangeSchema),
  wordingChangedNodeIds: z.array(nodeId)
});
export type ChangeEffect = z.infer<typeof ChangeEffectSchema>;

export const ApplicationEffectSchema = ChangeEffectSchema.extend({
  unlockedNodeIds: z.array(nodeId),
  hasUngroupedChanges: z.boolean()
});
export type ApplicationEffect = z.infer<typeof ApplicationEffectSchema>;

export const ApplicationSchema = z.strictObject({
  id: key,
  patchId: z.string().min(1),
  requestId: key,
  appliedAt: timestamp,
  beforeRev: z.number().int().positive(),
  selectedIndices: indices,
  recordIds: z.array(key),
  groups: z.array(z.strictObject({
    id: key,
    ...group,
    addedTargets: z.array(savedTarget),
    effect: ChangeEffectSchema.optional()
  })),
  nodeIds: z.array(nodeId),
  edgeKeys: z.array(z.string().min(1)),
  unlockedNodeIds: z.array(nodeId),
  effect: ApplicationEffectSchema.optional()
});
export type Application = z.infer<typeof ApplicationSchema>;

// Session history only. Never allow a proposal to include a snapshot restore.
export const RestoreSnapshotSchema = z.strictObject({
  op: z.literal("restore_snapshot"), rev: z.number().int().positive(),
  fromHash: z.string().min(1), toHash: z.string().min(1)
});
export type RestoreSnapshot = z.infer<typeof RestoreSnapshotSchema>;
