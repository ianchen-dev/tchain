import { describe, expect, it } from "vitest";
import type { RenderEdge, Status } from "@tchain/core";
import { resolveElkEdgeStyle } from "../src/components/ElkEdge.js";

function makeRenderEdge(
  kind: RenderEdge["kind"],
  targetEffectiveStatus?: Status
): RenderEdge {
  return {
    id: `R->N::${kind}`,
    source: "R",
    target: "N",
    kind,
    lifted: true,
    bypassedCount: 0,
    count: kind === "depends_on" ? 2 : 3,
    isCrossHierarchy: false,
    isExternal: false,
    isCapsuleEdge: false,
    ...(targetEffectiveStatus ? { targetEffectiveStatus } : {}),
    originalEdges: []
  };
}

describe("resolveElkEdgeStyle", () => {
  it.each<Status | undefined>([undefined, "active", "parked", "discarded"])(
    "preserves solid flow vs dashed depends_on for target status %s",
    (targetStatus) => {
      const flowStyle = resolveElkEdgeStyle({
        renderEdge: makeRenderEdge("flow", targetStatus),
        highlighted: false,
        dimmed: false
      });
      const dependsStyle = resolveElkEdgeStyle({
        renderEdge: makeRenderEdge("depends_on", targetStatus),
        highlighted: false,
        dimmed: false
      });

      expect(flowStyle.strokeDasharray).toBeUndefined();
      expect(dependsStyle.strokeDasharray).toBe("5 3");

      if (targetStatus === "parked") {
        expect(flowStyle.stroke).toBe("#94a3b8");
        expect(dependsStyle.stroke).toBe("#94a3b8");
        expect(flowStyle.markerEnd).toBe("url(#tc-arrow-muted)");
        expect(dependsStyle.markerEnd).toBe("url(#tc-arrow-muted)");
      } else if (targetStatus === "discarded") {
        expect(flowStyle.stroke).toBe("#cbd5e1");
        expect(dependsStyle.stroke).toBe("#cbd5e1");
        expect(flowStyle.markerEnd).toBe("url(#tc-arrow-muted)");
        expect(dependsStyle.markerEnd).toBe("url(#tc-arrow-muted)");
      } else {
        expect(flowStyle.stroke).toBe("#64748b");
        expect(dependsStyle.stroke).toBe("#475569");
        expect(flowStyle.markerEnd).toBe("url(#tc-arrow-default)");
        expect(dependsStyle.markerEnd).toBe("url(#tc-arrow-default)");
      }
    }
  );

  it("preserves solid flow vs dashed depends_on for diffAdded and highlighted states", () => {
    const addedFlow = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("flow", "parked"),
      highlighted: false,
      dimmed: false,
      diffAdded: true
    });
    const addedDepends = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("depends_on", "parked"),
      highlighted: false,
      dimmed: false,
      diffAdded: true
    });

    expect(addedFlow.stroke).toBe("#10b981");
    expect(addedFlow.strokeDasharray).toBeUndefined();
    expect(addedDepends.stroke).toBe("#10b981");
    expect(addedDepends.strokeDasharray).toBe("5 3");

    const highlightedFlow = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("flow", "discarded"),
      highlighted: true,
      dimmed: false
    });
    const highlightedDepends = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("depends_on", "discarded"),
      highlighted: true,
      dimmed: false
    });

    expect(highlightedFlow.stroke).toBe("#2563eb");
    expect(highlightedFlow.strokeDasharray).toBeUndefined();
    expect(highlightedDepends.stroke).toBe("#2563eb");
    expect(highlightedDepends.strokeDasharray).toBe("5 3");
  });

  it("keeps revises edges amber and long-dashed regardless of target status", () => {
    const revisesStyle = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("revises", "parked"),
      highlighted: false,
      dimmed: false
    });

    expect(revisesStyle.stroke).toBe("#d97706");
    expect(revisesStyle.markerEnd).toBe("url(#tc-arrow-revises)");
    expect(revisesStyle.strokeDasharray).toBe("6 4");
  });

  it("applies intra-lane accent color and cross-lane dashed handoff styles when task lanes overlay is active", () => {
    const intraLane = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("flow", "todo"),
      highlighted: false,
      dimmed: false,
      laneStroke: "#059669",
      laneMarkerId: "tc-arrow-lane-1",
      laneFocused: true
    });
    expect(intraLane.stroke).toBe("#059669");
    expect(intraLane.markerEnd).toBe("url(#tc-arrow-lane-1)");
    expect(intraLane.strokeWidth).toBe(2.8);
    expect(intraLane.opacity).toBe(1);

    const handoff = resolveElkEdgeStyle({
      renderEdge: makeRenderEdge("flow", "todo"),
      highlighted: false,
      dimmed: false,
      laneHandoff: true
    });
    expect(handoff.stroke).toBe("#94a3b8");
    expect(handoff.markerEnd).toBe("url(#tc-arrow-muted)");
    expect(handoff.strokeDasharray).toBe("4 4");
    expect(handoff.opacity).toBe(0.52);
  });
});
