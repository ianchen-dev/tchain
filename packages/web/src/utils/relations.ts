import {
  normalizeMultilineText,
  type DerivedGraph,
  type Edge,
  type Node,
  type Status
} from "@tchain/core";

export type RelationDirection = "incoming" | "outgoing";

export interface RelationItem {
  edge: Edge;
  peerId: string;
  peerNode: Node | undefined;
  effectiveStatus: Status | undefined;
  inheritedFromId: string | undefined;
  statusNote: string | undefined;
}

export type RelationStatusCounts = Record<Status, number>;

export interface RelationGroupSummary {
  items: RelationItem[];
  counts: RelationStatusCounts;
}

function createEmptyCounts(): RelationStatusCounts {
  return {
    todo: 0,
    active: 0,
    blocked: 0,
    done: 0,
    parked: 0,
    discarded: 0
  };
}

/**
 * Resolves peer node metadata and effective status for a list of incoming or outgoing edges.
 */
export function buildRelationGroupSummary(
  derived: DerivedGraph | null | undefined,
  edges: Edge[],
  direction: RelationDirection
): RelationGroupSummary {
  const counts = createEmptyCounts();
  const items: RelationItem[] = edges.map((edge) => {
    const peerId = direction === "incoming" ? edge.source : edge.target;
    const peerNode = derived?.nodeMap.get(peerId);
    const effectiveStatus = peerNode
      ? (derived?.effectiveStatus.get(peerId) ?? peerNode.status ?? "todo")
      : undefined;
    if (effectiveStatus) {
      counts[effectiveStatus] += 1;
    }
    const rawNote = peerNode?.statusNote ? normalizeMultilineText(peerNode.statusNote).trim() : "";
    return {
      edge,
      peerId,
      peerNode,
      effectiveStatus,
      inheritedFromId: peerNode ? derived?.inheritedStatusFrom.get(peerId) : undefined,
      statusNote: rawNote || undefined
    };
  });

  return { items, counts };
}
