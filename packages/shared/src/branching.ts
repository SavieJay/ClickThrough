export interface SceneNode {
  id: string;
  name: string;
  startTime: number;
  endTime: number;
  isStart: boolean;
}
export interface EdgeLink {
  id: string;
  fromInteractionId?: string | null;
  fromOptionId?: string | null;
  fromSceneId?: string | null;
  toSceneId?: string | null;
  toTimecode?: number | null;
}
export interface BranchIssue {
  level: 'error' | 'warning';
  code:
    | 'no_start'
    | 'multiple_starts'
    | 'unreachable'
    | 'dead_end'
    | 'missing_target'
    | 'bad_range'
    | 'overlap';
  sceneId?: string;
  edgeId?: string;
  message: string;
}

/**
 * Validate a scene graph. Scenes are linked by edges from an interaction choice
 * (via the interaction's scene) or by an implicit "end of scene" edge.
 * A dead end is a non-terminal scene with no way out (reported as a warning,
 * since ending the video there may be intended).
 */
export function validateBranches(
  scenes: SceneNode[],
  edges: EdgeLink[],
  interactionScene: Record<string, string | null | undefined>,
  terminalSceneIds: string[] = [],
): BranchIssue[] {
  const issues: BranchIssue[] = [];
  if (scenes.length === 0) return issues;
  const ids = new Set(scenes.map((s) => s.id));
  const starts = scenes.filter((s) => s.isStart);
  if (starts.length === 0)
    issues.push({ level: 'error', code: 'no_start', message: 'Choose a starting scene' });
  if (starts.length > 1)
    issues.push({
      level: 'error',
      code: 'multiple_starts',
      message: 'Only one scene can be the start',
    });

  for (const s of scenes) {
    if (s.endTime <= s.startTime) {
      issues.push({
        level: 'error',
        code: 'bad_range',
        sceneId: s.id,
        message: `“${s.name}” ends before it starts`,
      });
    }
  }

  const out = new Map<string, Set<string>>();
  for (const e of edges) {
    if (e.toSceneId && !ids.has(e.toSceneId)) {
      issues.push({
        level: 'error',
        code: 'missing_target',
        edgeId: e.id,
        message: 'A path points to a scene that no longer exists',
      });
      continue;
    }
    const from =
      e.fromSceneId ?? (e.fromInteractionId ? interactionScene[e.fromInteractionId] : null);
    if (!from) continue;
    if (!out.has(from)) out.set(from, new Set());
    if (e.toSceneId) out.get(from)!.add(e.toSceneId);
    else if (e.toTimecode != null) out.get(from)!.add(`@${e.toTimecode}`);
  }

  const start = starts[0];
  if (start) {
    const seen = new Set<string>([start.id]);
    const stack = [start.id];
    while (stack.length) {
      for (const n of out.get(stack.pop()!) ?? []) {
        if (ids.has(n) && !seen.has(n)) {
          seen.add(n);
          stack.push(n);
        }
      }
    }
    for (const s of scenes) {
      if (!seen.has(s.id)) {
        issues.push({
          level: 'warning',
          code: 'unreachable',
          sceneId: s.id,
          message: `“${s.name}” can’t be reached from the start`,
        });
      }
    }
  }

  const terminal = new Set(terminalSceneIds);
  for (const s of scenes) {
    if (!terminal.has(s.id) && (out.get(s.id)?.size ?? 0) === 0) {
      issues.push({
        level: 'warning',
        code: 'dead_end',
        sceneId: s.id,
        message: `“${s.name}” has no next step (the video ends here)`,
      });
    }
  }
  return issues;
}
