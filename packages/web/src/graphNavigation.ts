import type { ViewMode } from "@tchain/core";

export interface GraphNavEntry {
  graphId: string;
  graphTitle: string;
  fromNodeId: string;
  fromNodeTitle: string;
  drillRoot: string | null;
}

export interface GraphRoute {
  workspaceId?: string | null;
  graphId: string | null;
  nodeId: string | null;
  drillRoot: string | null;
  view: ViewMode;
}

export interface GraphNavigationOptions {
  nodeId?: string | null;
  drillRoot?: string | null;
  view?: ViewMode;
  stack?: GraphNavEntry[];
  requireValid?: boolean;
  history?: "push" | "replace" | "none";
}

export function parseGraphRoute(search: string): GraphRoute {
  const params = new URLSearchParams(search);
  const view = params.get("view");
  const workspaceId = params.get("workspace");
  return {
    ...(workspaceId ? { workspaceId } : {}),
    graphId: params.get("graph") || null,
    nodeId: params.get("node") || null,
    drillRoot: params.get("drill") || null,
    view: view === "focus" || view === "report" || view === "spine" ? view : "workspace"
  };
}

export function graphRouteSearch(route: GraphRoute, current = ""): string {
  const params = new URLSearchParams(current);
  for (const key of ["workspace", "graph", "node", "drill", "view"]) params.delete(key);
  if (route.workspaceId) params.set("workspace", route.workspaceId);
  if (route.graphId) params.set("graph", route.graphId);
  if (route.nodeId) params.set("node", route.nodeId);
  if (route.drillRoot) params.set("drill", route.drillRoot);
  if (route.view !== "workspace") params.set("view", route.view);
  const result = params.toString();
  return result ? `?${result}` : "";
}
