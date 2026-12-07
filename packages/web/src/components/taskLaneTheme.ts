export interface TaskLaneColor {
  id: number;
  name: string;
  accent: string;
  border: string;
  tint: string;
  tintSoft: string;
  glow: string;
  badgeText: string;
  markerId: string;
}

/**
 * High-distinction, accessible 12-color palette designed for light canvas readability.
 */
export const TASK_LANE_PALETTE: readonly TaskLaneColor[] = [
  {
    id: 0,
    name: "blue",
    accent: "#2563eb",
    border: "#60a5fa",
    tint: "#eff6ff",
    tintSoft: "rgba(37, 99, 235, 0.055)",
    glow: "rgba(37, 99, 235, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-0"
  },
  {
    id: 1,
    name: "emerald",
    accent: "#059669",
    border: "#34d399",
    tint: "#ecfdf5",
    tintSoft: "rgba(5, 150, 105, 0.055)",
    glow: "rgba(5, 150, 105, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-1"
  },
  {
    id: 2,
    name: "amber",
    accent: "#d97706",
    border: "#fbbf24",
    tint: "#fffbeb",
    tintSoft: "rgba(217, 119, 6, 0.06)",
    glow: "rgba(217, 119, 6, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-2"
  },
  {
    id: 3,
    name: "violet",
    accent: "#7c3aed",
    border: "#a78bfa",
    tint: "#f5f3ff",
    tintSoft: "rgba(124, 58, 237, 0.055)",
    glow: "rgba(124, 58, 237, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-3"
  },
  {
    id: 4,
    name: "rose",
    accent: "#e11d48",
    border: "#fb7185",
    tint: "#fff1f2",
    tintSoft: "rgba(225, 29, 72, 0.055)",
    glow: "rgba(225, 29, 72, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-4"
  },
  {
    id: 5,
    name: "cyan",
    accent: "#0891b2",
    border: "#22d3ee",
    tint: "#ecfeff",
    tintSoft: "rgba(8, 145, 178, 0.055)",
    glow: "rgba(8, 145, 178, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-5"
  },
  {
    id: 6,
    name: "orange",
    accent: "#ea580c",
    border: "#fb923c",
    tint: "#fff7ed",
    tintSoft: "rgba(234, 88, 12, 0.055)",
    glow: "rgba(234, 88, 12, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-6"
  },
  {
    id: 7,
    name: "indigo",
    accent: "#4f46e5",
    border: "#818cf8",
    tint: "#eef2ff",
    tintSoft: "rgba(79, 70, 229, 0.055)",
    glow: "rgba(79, 70, 229, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-7"
  },
  {
    id: 8,
    name: "teal",
    accent: "#0d9488",
    border: "#2dd4bf",
    tint: "#f0fdfa",
    tintSoft: "rgba(13, 148, 136, 0.055)",
    glow: "rgba(13, 148, 136, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-8"
  },
  {
    id: 9,
    name: "fuchsia",
    accent: "#c026d3",
    border: "#e879f9",
    tint: "#fdf4ff",
    tintSoft: "rgba(192, 38, 211, 0.055)",
    glow: "rgba(192, 38, 211, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-9"
  },
  {
    id: 10,
    name: "lime",
    accent: "#65a30d",
    border: "#a3e635",
    tint: "#f7fee7",
    tintSoft: "rgba(101, 163, 13, 0.06)",
    glow: "rgba(101, 163, 13, 0.24)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-10"
  },
  {
    id: 11,
    name: "slate",
    accent: "#475569",
    border: "#94a3b8",
    tint: "#f8fafc",
    tintSoft: "rgba(71, 85, 105, 0.06)",
    glow: "rgba(71, 85, 105, 0.22)",
    badgeText: "#ffffff",
    markerId: "tc-arrow-lane-11"
  }
];

export function getTaskLaneColor(laneIndex: number): TaskLaneColor {
  const safeIdx = Math.max(0, laneIndex - 1) % TASK_LANE_PALETTE.length;
  return TASK_LANE_PALETTE[safeIdx]!;
}

export interface NodeLaneHighlight {
  laneIndex: number;
  laneTitle: string;
  isDoneLane: boolean;
  color: TaskLaneColor;
  focused: boolean;
  dimmed: boolean;
}
