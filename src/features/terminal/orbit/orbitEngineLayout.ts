import type { OrbitNode, OrbitSize } from "./orbitTypes";
import { gapAngle, GAP, RING_CAP } from "./orbitEngineGeom";
import { collectGroups, layoutGroupCards, type HubGroup } from "./orbitEngineHub";
import { satOutwardAngle } from "./orbitEngineFit";

export type NodeState = {
  node: OrbitNode;
  size: OrbitSize;
  ring?: number;
  slot?: number;
  angle: number;
  hasAngle: boolean;
  satParentId?: string;
  satAngle: number;
  returning: boolean;
  transit?: boolean;
  stall?: number;
  stallDist?: number;
  x?: number;
  y?: number;
  prevTx?: number;
  prevTy?: number;
  restTarget?: { x: number; y: number };
};

export type LayoutInfo = {
  satellite: Map<string, boolean>;
  parent: Map<string, string>;
  ordered: string[];
  rings: number[];
  hubsActive: boolean;
  groups: HubGroup[];
};

export type LayoutRuntime = { groupOrder: string[] };

export function computeLayout(states: Map<string, NodeState>, runtime: LayoutRuntime): LayoutInfo {
  const candidate = (id: string) => { const st = states.get(id), p = st?.node.parentId; return !!st?.node.satellite && !!p && p !== id && states.has(p); };
  const cycle = new Set<string>();
  for (const id of states.keys()) {
    const seen = new Set<string>(); let cur = id;
    while (candidate(cur) && !seen.has(cur)) { seen.add(cur); cur = states.get(cur)?.node.parentId ?? ""; }
    if (seen.has(cur)) {
      let node: string | undefined = cur; const guard = new Set<string>();
      while (node && !guard.has(node)) { guard.add(node); cycle.add(node); node = states.get(node)?.node.parentId; }
    }
  }
  const satellite = new Map<string, boolean>(), parent = new Map<string, string>();
  for (const [id, st] of states) {
    const p = st.node.parentId, sat = candidate(id) && !cycle.has(id) && !!p && states.has(p);
    satellite.set(id, sat); if (sat && p) parent.set(id, p);
  }
  const depth = new Map<string, number>();
  const getDepth = (id: string): number => {
    const known = depth.get(id); if (known !== undefined) return known;
    const value = satellite.get(id) ? 1 + getDepth(parent.get(id) ?? "") : 0;
    depth.set(id, value); return value;
  };
  for (const id of states.keys()) getDepth(id);
  const ordered = [...states.keys()].sort((a, b) => (depth.get(a) ?? 0) - (depth.get(b) ?? 0));
  const grouped = collectGroups([...states.values()].map((st) => ({ id: st.node.id, satellite: satellite.get(st.node.id) ?? false, groupId: st.node.groupId })));
  if (grouped.hubsActive) {
    const present = new Set(grouped.groups.map((group) => group.id));
    const added = grouped.groups.map((g) => g.id).filter((id) => !runtime.groupOrder.includes(id));
    let addIdx = 0;
    const nextOrder: string[] = [];
    for (const id of runtime.groupOrder) {
      if (present.has(id)) nextOrder.push(id);
      else if (addIdx < added.length) nextOrder.push(added[addIdx++]!);
    }
    while (addIdx < added.length) nextOrder.push(added[addIdx++]!);
    runtime.groupOrder = nextOrder;
    const byId = new Map(grouped.groups.map((group) => [group.id, group]));
    grouped.groups = runtime.groupOrder.map((id) => byId.get(id)!).filter(Boolean);
  } else runtime.groupOrder = [];
  return { satellite, parent, ordered, rings: [], hubsActive: grouped.hubsActive, groups: grouped.groups };
}

export function assignLayout(states: Map<string, NodeState>, orbitPhase: number, runtime: LayoutRuntime): LayoutInfo {
  const info = computeLayout(states, runtime), usedRings = new Map<number, Set<number>>();
  if (!info.hubsActive) {
    for (const [id, sat] of info.satellite) {
      if (sat) continue;
      const st = states.get(id);
      if (!st) continue;
      let ring = st.ring, slot = st.slot, kept = false;
      if (ring !== undefined && slot !== undefined && ring >= 0 && ring < RING_CAP.length && slot >= 0 && slot < (RING_CAP[ring] ?? 0)) {
        const used = usedRings.get(ring) ?? new Set<number>();
        if (!used.has(slot)) { used.add(slot); usedRings.set(ring, used); kept = true; }
      }
      if (!kept) {
        let found = false;
        outer: for (let r = 0; r < RING_CAP.length; r++) {
          const used = usedRings.get(r) ?? new Set<number>();
          for (let s = 0; s < (RING_CAP[r] ?? 0); s++) if (!used.has(s)) { used.add(s); usedRings.set(r, used); ring = r; slot = s; found = true; break outer; }
        }
        if (!found) { ring = ring ?? 0; slot = slot ?? 0; }
      }
      if (ring === undefined || slot === undefined) continue;
      st.ring = ring; st.slot = slot;
      if (!st.hasAngle) {
        const angles: number[] = [];
        for (const [otherId, otherSat] of info.satellite) {
          if (otherSat || otherId === id) continue;
          const other = states.get(otherId);
          if (other?.ring === ring && other.hasAngle) angles.push(other.angle);
        }
        st.angle = gapAngle(angles, orbitPhase + 0.15 + ring * 0.2); st.hasAngle = true;
      }
    }
  }
  if (info.hubsActive) {
    const byParent = new Map<string, string[]>();
    for (const [id, sat] of info.satellite) {
      if (!sat) continue;
      const p = info.parent.get(id);
      if (!p) continue;
      let list = byParent.get(p);
      if (!list) { list = []; byParent.set(p, list); }
      list.push(id);
    }
    for (const group of info.groups) {
      const cards = group.mainIds.map((id) => { const st = states.get(id)!; return { id, width: st.size.width, height: st.size.height }; });
      const layout = layoutGroupCards(cards, GAP + 0.25, undefined, 0);
      for (const mainId of group.mainIds) {
        const kids = byParent.get(mainId);
        if (!kids) continue;
        kids.sort();
        const off = layout.offsets.get(mainId);
        const outAngle = off ? Math.atan2(off.y, off.x) : 0;
        for (let i = 0; i < kids.length; i += 1) {
          const st = states.get(kids[i]!);
          if (!st || st.satParentId === mainId) continue;
          st.satParentId = mainId;
          st.satAngle = satOutwardAngle(outAngle, i, kids.length);
        }
      }
    }
  }
  for (const [id, sat] of info.satellite) {
    if (!sat) continue;
    const st = states.get(id), p = info.parent.get(id);
    if (!st || !p || st.satParentId === p) continue;
    const angles: number[] = [];
    for (const [otherId, otherSat] of info.satellite) {
      if (!otherSat || otherId === id || info.parent.get(otherId) !== p) continue;
      const other = states.get(otherId);
      if (other?.satParentId === p) angles.push(other.satAngle);
    }
    st.satParentId = p; st.satAngle = gapAngle(angles, 0.55);
  }
  if (!info.hubsActive) {
    const rings = new Set<number>();
    for (const [id, sat] of info.satellite) if (!sat && states.get(id)?.ring !== undefined) rings.add(states.get(id)!.ring!);
    info.rings = [...rings].sort((a, b) => a - b);
  }
  return info;
}
