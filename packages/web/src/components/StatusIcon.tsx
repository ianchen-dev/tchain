import type { Status } from "@tchain/core";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  Circle,
  Flame,
  PauseCircle
} from "lucide-react";

/** Renders the canonical lucide icon for a node status. */
export function StatusIcon({ status }: { status: Status }) {
  switch (status) {
    case "active":
      return <Flame size={12} />;
    case "blocked":
      return <AlertTriangle size={12} />;
    case "done":
      return <CheckCircle2 size={12} />;
    case "parked":
      return <PauseCircle size={12} />;
    case "discarded":
      return <Ban size={12} />;
    default:
      return <Circle size={11} />;
  }
}
