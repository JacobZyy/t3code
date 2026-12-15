import { useGT } from "gt-react";
import { Maximize2Icon, MinusIcon, PlusIcon, RotateCcwIcon } from "lucide-react";
import {
  memo,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export type DagTone = "done" | "active" | "waiting" | "blocked" | "warning" | "pending";

export interface DagNodeItem {
  readonly id: string;
  readonly eyebrow: string;
  readonly headerBadge?: ReactNode;
  readonly tag?: string | undefined;
  readonly title: string;
  readonly meta?: string | undefined;
  readonly tone: DagTone;
  readonly badge?: string | undefined;
  readonly progressRatio?: number | undefined;
  readonly pulse?: boolean | undefined;
  readonly interactive?: boolean | undefined;
}

export interface DagEdgeItem {
  readonly from: string;
  readonly to: string;
  readonly label?: string | undefined;
  readonly tone?: DagTone | undefined;
}

export interface PositionedDagNode {
  readonly item: DagNodeItem;
  x: number;
  y: number;
  readonly layer: number;
}

export interface RoutedDagEdge {
  readonly edge: DagEdgeItem;
  readonly index: number;
  readonly tone: DagTone;
  readonly pathD: string;
  readonly labelX: number;
  readonly labelY: number;
}

export interface DagLayoutResult {
  readonly nodes: PositionedDagNode[];
  readonly byId: Map<string, PositionedDagNode>;
  readonly routedEdges: RoutedDagEdge[];
  readonly width: number;
  readonly height: number;
}

const PAD_X = 32;
const PAD_Y = 28;
const COL_GAP = 68;
const ROW_GAP = 22;
const CORRIDOR_MARGIN = 20;
const CORRIDOR_LANE_GAP = 14;
const OBSTACLE_PADDING_Y = 10;
const PORT_STEP_PX = 16;
const MAX_PORT_SPAN_RATIO = 0.56;

function segmentHitsNode(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  node: PositionedDagNode,
  nodeWidth: number,
  nodeHeight: number,
): boolean {
  const dx = x2 - x1;
  if (Math.abs(dx) < 1) return false;
  const leftX = Math.max(x1, node.x - 6);
  const rightX = Math.min(x2, node.x + nodeWidth + 6);
  if (rightX <= leftX) return false;
  const yAtLeft = y1 + ((leftX - x1) / dx) * (y2 - y1);
  const yAtRight = y1 + ((rightX - x1) / dx) * (y2 - y1);
  const segMinY = Math.min(yAtLeft, yAtRight);
  const segMaxY = Math.max(yAtLeft, yAtRight);
  return (
    segMaxY >= node.y - OBSTACLE_PADDING_Y && segMinY <= node.y + nodeHeight + OBSTACLE_PADDING_Y
  );
}

function allocateCorridorLane(
  intervals: Array<{ start: number; end: number; lane: number }>,
  start: number,
  end: number,
): number {
  const used = new Set<number>();
  for (const item of intervals) {
    if (start < item.end && end > item.start) used.add(item.lane);
  }
  let lane = 0;
  while (used.has(lane)) lane += 1;
  intervals.push({ start, end, lane });
  return lane;
}

function distributePortY(nodeY: number, nodeHeight: number, index: number, total: number): number {
  const center = nodeY + nodeHeight / 2;
  if (total <= 1) return center;
  const maxSpan = Math.min((total - 1) * PORT_STEP_PX, nodeHeight * MAX_PORT_SPAN_RATIO);
  const step = maxSpan / (total - 1);
  return center - maxSpan / 2 + index * step;
}

function buildRoundedPolylinePath(
  rawPoints: ReadonlyArray<{ x: number; y: number }>,
  radius = 12,
): string {
  const pts: Array<{ x: number; y: number }> = [];
  for (const p of rawPoints) {
    const prev = pts[pts.length - 1];
    if (prev && Math.abs(prev.x - p.x) < 0.5 && Math.abs(prev.y - p.y) < 0.5) continue;
    pts.push(p);
  }
  const simplified: Array<{ x: number; y: number }> = [];
  for (const p of pts) {
    while (simplified.length >= 2) {
      const a = simplified[simplified.length - 2]!;
      const b = simplified[simplified.length - 1]!;
      const sameX = Math.abs(a.x - b.x) < 0.5 && Math.abs(b.x - p.x) < 0.5;
      const sameY = Math.abs(a.y - b.y) < 0.5 && Math.abs(b.y - p.y) < 0.5;
      if (sameX || sameY) simplified.pop();
      else break;
    }
    simplified.push(p);
  }
  if (simplified.length === 0) return "";
  if (simplified.length === 1) return `M ${simplified[0]!.x} ${simplified[0]!.y}`;

  let d = `M ${simplified[0]!.x.toFixed(1)} ${simplified[0]!.y.toFixed(1)}`;
  for (let i = 1; i < simplified.length - 1; i++) {
    const prev = simplified[i - 1]!;
    const curr = simplified[i]!;
    const next = simplified[i + 1]!;
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const len1 = Math.hypot(v1x, v1y);
    const len2 = Math.hypot(v2x, v2y);
    if (len1 < 0.5 || len2 < 0.5) continue;
    const r = Math.min(radius, len1 / 2, len2 / 2);
    const p1x = curr.x - (v1x / len1) * r;
    const p1y = curr.y - (v1y / len1) * r;
    const p2x = curr.x + (v2x / len2) * r;
    const p2y = curr.y + (v2y / len2) * r;
    d += ` L ${p1x.toFixed(1)} ${p1y.toFixed(1)} Q ${curr.x.toFixed(1)} ${curr.y.toFixed(1)}, ${p2x.toFixed(1)} ${p2y.toFixed(1)}`;
  }
  const last = simplified[simplified.length - 1]!;
  d += ` L ${last.x.toFixed(1)} ${last.y.toFixed(1)}`;
  return d;
}

export function computeDagLayout(
  items: readonly DagNodeItem[],
  edges: readonly DagEdgeItem[],
  nodeWidth: number,
  nodeHeight: number,
): DagLayoutResult {
  const idSet = new Set(items.map((n) => n.id));
  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const n of items) {
    indegree.set(n.id, 0);
    outgoing.set(n.id, []);
  }
  for (const e of edges) {
    if (!idSet.has(e.from) || !idSet.has(e.to) || e.from === e.to) continue;
    outgoing.get(e.from)!.push(e.to);
    indegree.set(e.to, (indegree.get(e.to) ?? 0) + 1);
  }

  // Kahn topological layering using longest path from any root.
  const layerById = new Map<string, number>();
  const queue: string[] = [];
  for (const n of items) {
    if ((indegree.get(n.id) ?? 0) === 0) {
      queue.push(n.id);
      layerById.set(n.id, 0);
    }
  }

  const visited = new Set<string>();
  while (queue.length > 0) {
    const curr = queue.shift()!;
    visited.add(curr);
    const currLayer = layerById.get(curr) ?? 0;
    for (const next of outgoing.get(curr) ?? []) {
      const prevLayer = layerById.get(next) ?? 0;
      if (currLayer + 1 > prevLayer) layerById.set(next, currLayer + 1);
      const nextDeg = (indegree.get(next) ?? 1) - 1;
      indegree.set(next, nextDeg);
      if (nextDeg === 0) queue.push(next);
    }
  }

  for (const n of items) {
    if (!visited.has(n.id)) layerById.set(n.id, 0);
  }

  const columns = new Map<number, DagNodeItem[]>();
  let maxLayer = 0;
  for (const n of items) {
    const layer = layerById.get(n.id) ?? 0;
    if (layer > maxLayer) maxLayer = layer;
    const bucket = columns.get(layer) ?? [];
    bucket.push(n);
    columns.set(layer, bucket);
  }

  let maxRows = 1;
  for (const bucket of columns.values()) {
    if (bucket.length > maxRows) maxRows = bucket.length;
  }

  const contentHeight = maxRows * nodeHeight + Math.max(0, maxRows - 1) * ROW_GAP;
  const baseHeight = Math.max(150, contentHeight + PAD_Y * 2);
  const totalWidth = Math.max(320, (maxLayer + 1) * nodeWidth + maxLayer * COL_GAP + PAD_X * 2);

  const positioned: PositionedDagNode[] = [];
  const byId = new Map<string, PositionedDagNode>();
  const nodesByLayer = new Map<number, PositionedDagNode[]>();

  for (let layer = 0; layer <= maxLayer; layer++) {
    const bucket = columns.get(layer) ?? [];
    const colHeight = bucket.length * nodeHeight + Math.max(0, bucket.length - 1) * ROW_GAP;
    const startY = Math.round((baseHeight - colHeight) / 2);
    const x = PAD_X + layer * (nodeWidth + COL_GAP);
    const layerNodes: PositionedDagNode[] = [];
    bucket.forEach((item, idx) => {
      const y = startY + idx * (nodeHeight + ROW_GAP);
      const entry: PositionedDagNode = { item, x, y, layer };
      positioned.push(entry);
      byId.set(item.id, entry);
      layerNodes.push(entry);
    });
    nodesByLayer.set(layer, layerNodes);
  }

  interface EdgePlan {
    edge: DagEdgeItem;
    index: number;
    fromNode: PositionedDagNode;
    toNode: PositionedDagNode;
    tone: DagTone;
    corridorSide: "none" | "top" | "bottom";
    corridorY: number;
    lane: number;
  }

  const topIntervals: Array<{ start: number; end: number; lane: number }> = [];
  const bottomIntervals: Array<{ start: number; end: number; lane: number }> = [];
  const plans: EdgePlan[] = [];
  const globalBottom = positioned.reduce(
    (acc, n) => Math.max(acc, n.y + nodeHeight),
    baseHeight - PAD_Y,
  );

  edges.forEach((edge, index) => {
    const fromNode = byId.get(edge.from);
    const toNode = byId.get(edge.to);
    if (!fromNode || !toNode || edge.from === edge.to) return;
    const targetTone = toNode.item.tone;
    const tone =
      edge.tone ??
      (targetTone === "done" && fromNode.item.tone !== "done" ? "pending" : targetTone);
    const fromCy = fromNode.y + nodeHeight / 2;
    const toCy = toNode.y + nodeHeight / 2;

    let corridorSide: "none" | "top" | "bottom" = "none";
    let corridorY = 0;
    let lane = 0;

    if (toNode.layer > fromNode.layer + 1) {
      const intermediates: PositionedDagNode[] = [];
      for (let l = fromNode.layer + 1; l < toNode.layer; l++) {
        for (const n of nodesByLayer.get(l) ?? []) intermediates.push(n);
      }
      const hasCollision = intermediates.some((mid) =>
        segmentHitsNode(
          fromNode.x + nodeWidth,
          fromCy,
          toNode.x - 2,
          toCy,
          mid,
          nodeWidth,
          nodeHeight,
        ),
      );
      if (hasCollision && intermediates.length > 0) {
        let minTop = Number.POSITIVE_INFINITY;
        let maxBottom = Number.NEGATIVE_INFINITY;
        for (const mid of intermediates) {
          minTop = Math.min(minTop, mid.y);
          maxBottom = Math.max(maxBottom, mid.y + nodeHeight);
        }
        const baseTop = minTop - CORRIDOR_MARGIN;
        const baseBottom = maxBottom + CORRIDOR_MARGIN;
        const distTop = Math.abs(fromCy - baseTop) + Math.abs(toCy - baseTop);
        const distBottom = Math.abs(fromCy - baseBottom) + Math.abs(toCy - baseBottom);
        if (distTop < distBottom) {
          corridorSide = "top";
          lane = allocateCorridorLane(topIntervals, fromNode.layer, toNode.layer);
          corridorY = baseTop - lane * CORRIDOR_LANE_GAP;
        } else {
          corridorSide = "bottom";
          lane = allocateCorridorLane(bottomIntervals, fromNode.layer, toNode.layer);
          corridorY = baseBottom + lane * CORRIDOR_LANE_GAP;
        }
      }
    } else if (toNode.layer <= fromNode.layer) {
      corridorSide = "bottom";
      const spanStart = Math.min(fromNode.layer, toNode.layer);
      const spanEnd = Math.max(fromNode.layer, toNode.layer) + 1;
      lane = allocateCorridorLane(bottomIntervals, spanStart, spanEnd);
      corridorY = globalBottom + CORRIDOR_MARGIN + lane * CORRIDOR_LANE_GAP;
    }

    plans.push({ edge, index, fromNode, toNode, tone, corridorSide, corridorY, lane });
  });

  let minY = PAD_Y;
  let maxY = baseHeight - PAD_Y;
  for (const plan of plans) {
    if (plan.corridorSide !== "none") {
      minY = Math.min(minY, plan.corridorY);
      maxY = Math.max(maxY, plan.corridorY);
    }
  }
  const shiftY = minY < PAD_Y ? Math.ceil(PAD_Y - minY) : 0;
  if (shiftY > 0) {
    for (const node of positioned) node.y += shiftY;
    for (const plan of plans) {
      if (plan.corridorSide !== "none") plan.corridorY += shiftY;
    }
  }
  const totalHeight = Math.max(baseHeight + shiftY, Math.ceil(maxY + shiftY + PAD_Y));

  const outgoingByNode = new Map<string, EdgePlan[]>();
  const incomingByNode = new Map<string, EdgePlan[]>();
  for (const plan of plans) {
    const outList = outgoingByNode.get(plan.fromNode.item.id) ?? [];
    outList.push(plan);
    outgoingByNode.set(plan.fromNode.item.id, outList);

    const inList = incomingByNode.get(plan.toNode.item.id) ?? [];
    inList.push(plan);
    incomingByNode.set(plan.toNode.item.id, inList);
  }

  const outPortIndex = new Map<EdgePlan, { idx: number; total: number }>();
  for (const list of outgoingByNode.values()) {
    list.sort((a, b) => {
      const aY = a.corridorSide !== "none" ? a.corridorY : a.toNode.y + nodeHeight / 2;
      const bY = b.corridorSide !== "none" ? b.corridorY : b.toNode.y + nodeHeight / 2;
      return aY !== bY ? aY - bY : a.toNode.layer - b.toNode.layer;
    });
    list.forEach((p, idx) => outPortIndex.set(p, { idx, total: list.length }));
  }

  const inPortIndex = new Map<EdgePlan, { idx: number; total: number }>();
  for (const list of incomingByNode.values()) {
    list.sort((a, b) => {
      const aY = a.corridorSide !== "none" ? a.corridorY : a.fromNode.y + nodeHeight / 2;
      const bY = b.corridorSide !== "none" ? b.corridorY : b.fromNode.y + nodeHeight / 2;
      return aY !== bY ? aY - bY : a.fromNode.layer - b.fromNode.layer;
    });
    list.forEach((p, idx) => inPortIndex.set(p, { idx, total: list.length }));
  }

  const routedEdges: RoutedDagEdge[] = plans.map((plan) => {
    const outInfo = outPortIndex.get(plan) ?? { idx: 0, total: 1 };
    const inInfo = inPortIndex.get(plan) ?? { idx: 0, total: 1 };
    const startX = plan.fromNode.x + nodeWidth;
    const startY = distributePortY(plan.fromNode.y, nodeHeight, outInfo.idx, outInfo.total);
    const endX = plan.toNode.x - 1.5;
    const endY = distributePortY(plan.toNode.y, nodeHeight, inInfo.idx, inInfo.total);

    if (plan.corridorSide === "none") {
      const dx = Math.max(24, (endX - startX) * 0.48);
      const pathD = `M ${startX.toFixed(1)} ${startY.toFixed(1)} C ${(startX + dx).toFixed(1)} ${startY.toFixed(1)}, ${(endX - dx).toFixed(1)} ${endY.toFixed(1)}, ${endX.toFixed(1)} ${endY.toFixed(1)}`;
      return {
        edge: plan.edge,
        index: plan.index,
        tone: plan.tone,
        pathD,
        labelX: (startX + endX) / 2,
        labelY: (startY + endY) / 2 - 7,
      };
    }

    const laneShift = Math.min(plan.lane * 6, 14);
    const exitX = startX + Math.min(26, COL_GAP * 0.42) + laneShift;
    const enterX = plan.toNode.x - Math.min(28, COL_GAP * 0.44) - laneShift;
    const pathD = buildRoundedPolylinePath(
      [
        { x: startX, y: startY },
        { x: exitX, y: startY },
        { x: exitX, y: plan.corridorY },
        { x: enterX, y: plan.corridorY },
        { x: enterX, y: endY },
        { x: endX, y: endY },
      ],
      12,
    );
    return {
      edge: plan.edge,
      index: plan.index,
      tone: plan.tone,
      pathD,
      labelX: (exitX + enterX) / 2,
      labelY: plan.corridorY - 7,
    };
  });

  return { nodes: positioned, byId, routedEdges, width: totalWidth, height: totalHeight };
}

export function computeConnectedHighlightSet(
  focusId: string | null,
  edges: readonly DagEdgeItem[],
): Set<string> | null {
  if (!focusId || edges.length === 0) return null;
  const forward = new Map<string, string[]>();
  const backward = new Map<string, string[]>();
  for (const e of edges) {
    const f = forward.get(e.from) ?? [];
    f.push(e.to);
    forward.set(e.from, f);
    const b = backward.get(e.to) ?? [];
    b.push(e.from);
    backward.set(e.to, b);
  }
  const connected = new Set<string>([focusId]);
  const walk = (adj: Map<string, string[]>) => {
    const stack = [focusId];
    while (stack.length > 0) {
      const curr = stack.pop()!;
      for (const next of adj.get(curr) ?? []) {
        if (!connected.has(next)) {
          connected.add(next);
          stack.push(next);
        }
      }
    }
  };
  walk(forward);
  walk(backward);
  return connected;
}

const NODE_TONE_CLASSES: Record<
  DagTone,
  {
    readonly card: string;
    readonly accentBar: string;
    readonly eyebrow: string;
    readonly dot: string;
  }
> = {
  done: {
    card: "border-success/35 bg-card hover:border-success/70",
    accentBar: "bg-success",
    eyebrow: "text-success-foreground",
    dot: "bg-success",
  },
  active: {
    card: "border-primary/80 bg-card shadow-sm ring-2 ring-primary/15 hover:border-primary",
    accentBar: "bg-primary",
    eyebrow: "text-primary",
    dot: "bg-primary",
  },
  waiting: {
    card: "border-info/45 bg-card hover:border-info/80",
    accentBar: "bg-info",
    eyebrow: "text-info-foreground",
    dot: "bg-info",
  },
  blocked: {
    card: "border-destructive/55 bg-card ring-1 ring-destructive/15 hover:border-destructive",
    accentBar: "bg-destructive",
    eyebrow: "text-destructive-foreground",
    dot: "bg-destructive",
  },
  warning: {
    card: "border-warning/55 bg-card hover:border-warning",
    accentBar: "bg-warning",
    eyebrow: "text-warning-foreground",
    dot: "bg-warning",
  },
  pending: {
    card: "border-border bg-card/85 hover:border-foreground/25",
    accentBar: "bg-border",
    eyebrow: "text-muted-foreground",
    dot: "bg-muted-foreground/45",
  },
};

const EDGE_TONE_STROKE: Record<DagTone, string> = {
  done: "text-success/75",
  active: "text-primary",
  waiting: "text-info/75",
  blocked: "text-destructive/80",
  warning: "text-warning/80",
  pending: "text-muted-foreground/30",
};

const MIN_ZOOM = 0.45;
const MAX_ZOOM = 1.65;

export interface JtaoDagCanvasProps {
  readonly nodes: readonly DagNodeItem[];
  readonly edges: readonly DagEdgeItem[];
  readonly selectedId?: string | null | undefined;
  readonly nodeWidth?: number | undefined;
  readonly nodeHeight?: number | undefined;
  readonly emptyText?: string | undefined;
  readonly highlightConnectedOnHover?: boolean | undefined;
  readonly pannable?: boolean | undefined;
  readonly className?: string | undefined;
  readonly onSelect?: ((id: string) => void) | undefined;
}

export const JtaoDagCanvas = memo(function JtaoDagCanvas({
  nodes,
  edges,
  selectedId,
  nodeWidth = 192,
  nodeHeight = 80,
  emptyText,
  highlightConnectedOnHover = true,
  pannable = false,
  className,
  onSelect,
}: JtaoDagCanvasProps) {
  const gt = useGT();
  const markerPrefix = useId().replace(/:/g, "");
  const viewportRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
  } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [isDragging, setIsDragging] = useState(false);

  const layout = computeDagLayout(nodes, edges, nodeWidth, nodeHeight);
  const highlightSet = highlightConnectedOnHover
    ? computeConnectedHighlightSet(hoveredId, edges)
    : null;

  const fitToViewport = useStableCallback(() => {
    const el = viewportRef.current;
    if (!el || !pannable) {
      setZoom(1);
      setPan({ x: 0, y: 0 });
      return;
    }
    const vw = el.clientWidth;
    const vh = el.clientHeight;
    if (vw <= 0 || vh <= 0) return;
    const scaleX = (vw - 32) / layout.width;
    const scaleY = (vh - 32) / layout.height;
    const nextZoom = Math.min(1, Math.max(MIN_ZOOM, Math.min(scaleX, scaleY)));
    const nextX = Math.round((vw - layout.width * nextZoom) / 2);
    const nextY = Math.round((vh - layout.height * nextZoom) / 2);
    setZoom(Number(nextZoom.toFixed(2)));
    setPan({ x: nextX, y: Math.max(16, nextY) });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the mounted viewport when graph dimensions change, preserving manual pan and zoom between fits.
  useEffect(() => {
    if (!pannable) return;
    fitToViewport();
  }, [fitToViewport, pannable, layout.width, layout.height]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!pannable || event.button !== 0) return;
    const target = event.target;
    if (target instanceof HTMLElement && target.closest("button")) return;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: pan.x,
      originY: pan.y,
    };
    setIsDragging(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    setPan({
      x: drag.originX + (event.clientX - drag.startX),
      y: drag.originY + (event.clientY - drag.startY),
    });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setIsDragging(false);
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {}
  };

  const handleWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!pannable) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.1 : -0.1;
      setZoom((prev) => Number(Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev + delta)).toFixed(2)));
      return;
    }
    setPan((prev) => ({
      x: prev.x - event.deltaX,
      y: prev.y - event.deltaY,
    }));
  };

  if (nodes.length === 0) {
    return (
      <div
        className={cn(
          "flex h-44 items-center justify-center rounded-xl border border-dashed border-border bg-muted/30 text-xs text-muted-foreground",
          className,
        )}
      >
        {emptyText ?? gt`No nodes to display`}
      </div>
    );
  }

  const graphBody = (
    <div
      className="relative shrink-0"
      style={{
        width: layout.width,
        height: layout.height,
        ...(pannable
          ? {
              transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
              transformOrigin: "0 0",
            }
          : {}),
      }}
    >
      <svg
        className="pointer-events-none absolute inset-0 overflow-visible"
        width={layout.width}
        height={layout.height}
        aria-hidden="true"
      >
        <defs>
          {Object.entries(EDGE_TONE_STROKE).map(([tone, stroke]) => (
            <marker
              key={tone}
              id={`${markerPrefix}-arrow-${tone}`}
              viewBox="0 0 10 10"
              refX="9"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto-start-reverse"
              className={stroke}
            >
              <path d="M 1 1.5 L 9.5 5 L 1 8.5 L 2.8 5 z" fill="currentColor" />
            </marker>
          ))}
        </defs>

        {layout.routedEdges.map(({ edge, index, tone, pathD, labelX, labelY }) => {
          const dimmed =
            highlightSet !== null && !(highlightSet.has(edge.from) && highlightSet.has(edge.to));
          return (
            <g
              key={`${edge.from}->${edge.to}-${index}`}
              className={cn(
                EDGE_TONE_STROKE[tone],
                "transition-opacity duration-150",
                dimmed && "opacity-20",
              )}
            >
              <path
                d={pathD}
                fill="none"
                stroke="currentColor"
                strokeWidth={tone === "active" || (!dimmed && highlightSet !== null) ? 1.9 : 1.4}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeDasharray={
                  tone === "active" || tone === "waiting" || tone === "warning" ? "5 4" : undefined
                }
                markerEnd={`url(#${markerPrefix}-arrow-${tone})`}
              />
              {edge.label ? (
                <text
                  x={labelX}
                  y={labelY}
                  textAnchor="middle"
                  fontSize="10"
                  fill="currentColor"
                  className="font-mono font-medium"
                >
                  {edge.label}
                </text>
              ) : null}
            </g>
          );
        })}
      </svg>

      {layout.nodes.map(({ item, x, y }) => {
        const style = NODE_TONE_CLASSES[item.tone];
        const isSelected = selectedId === item.id;
        const dimmed = highlightSet !== null && !highlightSet.has(item.id);
        const clickable = item.interactive !== false && Boolean(onSelect);

        return (
          <SharedTooltipTrigger
            key={item.id}
            label={item.title}
            disabled={false}
            render={
              <button
                type="button"
                disabled={!clickable}
                style={{ left: x, top: y, width: nodeWidth, height: nodeHeight }}
                onMouseEnter={() => setHoveredId(item.id)}
                onMouseLeave={() => setHoveredId((curr) => (curr === item.id ? null : curr))}
                onFocus={() => setHoveredId(item.id)}
                onBlur={() => setHoveredId((curr) => (curr === item.id ? null : curr))}
                onClick={() => {
                  if (clickable) onSelect?.(item.id);
                }}
                className={cn(
                  "absolute flex flex-col justify-between overflow-hidden rounded-lg border py-2 pr-2.5 pl-3 text-left shadow-2xs transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                  clickable ? "cursor-pointer" : "cursor-default border-dashed opacity-75",
                  style.card,
                  isSelected && "ring-2 ring-primary ring-offset-2 ring-offset-background",
                  dimmed && "opacity-30",
                )}
              />
            }
          >
            <span
              className={cn("absolute inset-y-0 left-0 w-1", style.accentBar)}
              aria-hidden="true"
            />
            <div className="flex w-full items-center justify-between gap-1.5">
              <span
                className={cn("me-auto truncate font-mono text-2xs font-semibold", style.eyebrow)}
              >
                {item.eyebrow}
              </span>
              {item.headerBadge}
              {item.tag ? (
                <span className="shrink-0 font-mono text-3xs text-muted-foreground">
                  {item.tag}
                </span>
              ) : null}
            </div>

            <div className="w-full truncate text-xs font-medium text-foreground">{item.title}</div>

            <div className="flex w-full items-center justify-between gap-1.5 text-2xs">
              <span className="flex min-w-0 items-center gap-1.5 font-mono text-muted-foreground">
                <span className="relative inline-flex size-1.5 shrink-0 items-center justify-center">
                  {item.pulse ? (
                    <span
                      className={cn(
                        "absolute -inset-0.5 rounded-full opacity-75 animate-ping",
                        style.dot,
                      )}
                    />
                  ) : null}
                  <span className={cn("relative size-1.5 rounded-full", style.dot)} />
                </span>
                <span className="truncate">{item.meta ?? item.tone}</span>
              </span>
              {item.badge ? (
                <span className="shrink-0 rounded bg-warning/15 px-1 py-0.5 font-mono text-3xs leading-none font-medium text-warning-foreground">
                  {item.badge}
                </span>
              ) : null}
            </div>

            {item.progressRatio !== undefined ? (
              <span aria-hidden="true" className="absolute inset-x-0 bottom-0 h-0.5 bg-border/60">
                <span
                  className={cn("block h-full transition-[width]", style.accentBar)}
                  style={{
                    width: `${Math.max(0, Math.min(100, Math.round(item.progressRatio * 100)))}%`,
                  }}
                />
              </span>
            ) : null}
          </SharedTooltipTrigger>
        );
      })}
    </div>
  );

  const fitLabel = gt`Fit to canvas`;
  const resetLabel = gt`Reset to 100%`;
  return (
    <div
      ref={viewportRef}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onWheel={handleWheel}
      className={cn(
        "relative rounded-xl border border-border/80 bg-muted/25",
        pannable
          ? cn("overflow-hidden select-none", isDragging ? "cursor-grabbing" : "cursor-grab")
          : "overflow-auto",
        className,
      )}
      style={{
        backgroundImage:
          "radial-gradient(color-mix(in oklab, var(--foreground) 11%, transparent) 1px, transparent 1px)",
        backgroundSize: "18px 18px",
      }}
    >
      {graphBody}

      {pannable ? (
        <div className="pointer-events-auto absolute right-3 bottom-3 z-10 flex items-center gap-0.5 rounded-lg border border-border bg-card/90 p-0.5 shadow-sm backdrop-blur-sm">
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Zoom out`}
            onClick={() => setZoom((prev) => Number(Math.max(MIN_ZOOM, prev - 0.15).toFixed(2)))}
          >
            <MinusIcon className="size-3.5" />
          </Button>
          <span className="min-w-10 text-center font-mono text-2xs tabular-nums text-muted-foreground">
            {Math.round(zoom * 100)}%
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Zoom in`}
            onClick={() => setZoom((prev) => Number(Math.min(MAX_ZOOM, prev + 0.15).toFixed(2)))}
          >
            <PlusIcon className="size-3.5" />
          </Button>
          <div className="mx-0.5 h-3.5 w-px bg-border" />
          <SharedTooltipTrigger
            label={fitLabel}
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={fitLabel}
                onClick={fitToViewport}
              />
            }
          >
            <Maximize2Icon className="size-3.5" />
          </SharedTooltipTrigger>
          <SharedTooltipTrigger
            label={resetLabel}
            render={
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={resetLabel}
                onClick={() => {
                  setZoom(1);
                  setPan({ x: 24, y: 24 });
                }}
              />
            }
          >
            <RotateCcwIcon className="size-3" />
          </SharedTooltipTrigger>
        </div>
      ) : null}
    </div>
  );
});
