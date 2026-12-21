'use client';

import { useEffect, useMemo } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useEdgesState,
  useNodesState,
  type Edge,
  type Node,
  type NodeProps,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import { INTERACTION_LABELS, type SceneInput } from '@clickthrough/shared';
import { Button } from '@/components/ui/button';
import { formatDuration } from '@/lib/types';
import { newId, useEditor } from './store';

type SceneNodeData = { scene: SceneInput; issues: string[] };

function SceneNode({ data, selected }: NodeProps<Node<SceneNodeData>>) {
  const { scene, issues } = data;
  return (
    <div
      className={`min-w-40 rounded-lg border bg-background px-3 py-2 text-xs shadow-sm ${selected ? 'border-primary' : issues.length ? 'border-amber-500' : 'border-border'}`}
    >
      <Handle type="target" position={Position.Left} />
      <p className="font-semibold">
        {scene.isStart && (
          <span className="mr-1 rounded bg-primary px-1 text-[10px] text-primary-foreground">
            START
          </span>
        )}
        {scene.name}
      </p>
      <p className="text-muted-foreground">
        {formatDuration(scene.startTime)} – {formatDuration(scene.endTime)}
      </p>
      {issues.map((m) => (
        <p key={m} className="mt-1 text-amber-700">
          {m}
        </p>
      ))}
      <Handle type="source" position={Position.Right} />
    </div>
  );
}
const nodeTypes = { scene: SceneNode };

function SceneList() {
  const scenes = useEditor((s) => s.doc.scenes);
  const change = useEditor((s) => s.change);
  const time = useEditor((s) => s.time);
  const duration = useEditor((s) => s.duration);
  const setScene = (id: string, patch: Partial<SceneInput>) =>
    change(
      (d) => ({
        ...d,
        scenes: d.scenes.map((s) =>
          s.id === id ? { ...s, ...patch } : patch.isStart ? { ...s, isStart: false } : s,
        ),
      }),
      `scene:${id}:${Object.keys(patch).join(',')}`,
    );
  const add = () => {
    const start = Math.round(time * 10) / 10;
    const end = Math.min(duration || start + 10, start + 10);
    change((d) => ({
      ...d,
      scenes: [
        ...d.scenes,
        {
          id: newId(),
          name: `Scene ${d.scenes.length + 1}`,
          startTime: start,
          endTime: Math.max(end, start + 0.1),
          isStart: d.scenes.length === 0,
          posX: d.scenes.length * 240,
          posY: 0,
        },
      ],
    }));
  };
  return (
    <div className="flex flex-col gap-2">
      <p className="text-[11px] text-muted-foreground">
        A scene is a time range of the video. Connect scenes from answer options or buttons
        (&quot;Go to scene&quot;), or drag between scenes in the graph to set what plays next.
      </p>
      {scenes.map((s) => (
        <div key={s.id} className="flex flex-col gap-1 rounded-md border border-border p-2 text-xs">
          <div className="flex items-center gap-1">
            <input
              aria-label="Scene name"
              className="h-7 flex-1 rounded border border-border bg-background px-2"
              value={s.name}
              onChange={(e) => setScene(s.id, { name: e.target.value })}
            />
            <button
              type="button"
              aria-label={`Delete scene ${s.name}`}
              className="rounded p-1 hover:bg-muted"
              onClick={() =>
                change((d) => ({
                  ...d,
                  scenes: d.scenes.filter((x) => x.id !== s.id),
                  edges: d.edges.filter((e) => e.toSceneId !== s.id && e.fromSceneId !== s.id),
                  interactions: d.interactions.map((i) =>
                    i.sceneId === s.id ? { ...i, sceneId: null } : i,
                  ),
                }))
              }
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="flex items-center gap-1">
            <label className="flex items-center gap-1">
              From
              <input
                aria-label={`${s.name} start (seconds)`}
                type="number"
                step={0.1}
                min={0}
                className="h-7 w-16 rounded border border-border bg-background px-1"
                value={s.startTime}
                onChange={(e) => setScene(s.id, { startTime: Number(e.target.value) })}
              />
            </label>
            <label className="flex items-center gap-1">
              to
              <input
                aria-label={`${s.name} end (seconds)`}
                type="number"
                step={0.1}
                min={0}
                className="h-7 w-16 rounded border border-border bg-background px-1"
                value={s.endTime}
                onChange={(e) => setScene(s.id, { endTime: Number(e.target.value) })}
              />
            </label>
            <label className="ml-auto flex items-center gap-1">
              <input
                type="radio"
                name="start-scene"
                checked={s.isStart}
                onChange={() => setScene(s.id, { isStart: true })}
              />{' '}
              Start
            </label>
          </div>
        </div>
      ))}
      <Button type="button" variant="outline" size="sm" onClick={add}>
        <Plus className="h-3.5 w-3.5" /> Scene from playhead
      </Button>
    </div>
  );
}

export function BranchIssues() {
  const issues = useEditor((s) => s.branchIssues);
  if (!issues.length)
    return <p className="text-xs text-emerald-700">No branching problems found.</p>;
  return (
    <ul className="flex flex-col gap-1" aria-label="Branching problems">
      {issues.map((i, idx) => (
        <li
          key={idx}
          className={`rounded px-2 py-1 text-xs ${i.level === 'error' ? 'bg-red-50 text-red-800' : 'bg-amber-50 text-amber-800'}`}
        >
          <strong className="mr-1">{i.level === 'error' ? 'Error' : 'Warning'}:</strong>
          {i.message}
        </li>
      ))}
    </ul>
  );
}

/** Graph view: scenes as nodes, choices (option/button → scene) and "then play" links as edges. */
export function BranchGraph() {
  const doc = useEditor((s) => s.doc);
  const issues = useEditor((s) => s.branchIssues);
  const change = useEditor((s) => s.change);

  const derived = useMemo(() => {
    const byScene = new Map<string, string[]>();
    for (const i of issues)
      if (i.sceneId)
        byScene.set(i.sceneId, [...(byScene.get(i.sceneId) ?? []), i.code.replace('_', ' ')]);
    const nodes: Node<SceneNodeData>[] = doc.scenes.map((s) => ({
      id: s.id,
      type: 'scene',
      position: { x: s.posX, y: s.posY },
      data: { scene: s, issues: byScene.get(s.id) ?? [] },
    }));
    const label = (e: (typeof doc.edges)[number]) => {
      if (e.label) return e.label;
      const it = doc.interactions.find((i) => i.id === e.fromInteractionId);
      if (!it) return 'then';
      const opt = (it.config as { options?: { id: string; label: string }[] }).options?.find(
        (o) => o.id === e.fromOptionId,
      );
      return opt?.label ?? it.title ?? INTERACTION_LABELS[it.type];
    };
    const edges: Edge[] = doc.edges.flatMap((e) => {
      const from =
        e.fromSceneId ?? doc.interactions.find((i) => i.id === e.fromInteractionId)?.sceneId;
      if (!from || !e.toSceneId) return [];
      return [
        {
          id: e.id,
          source: from,
          target: e.toSceneId,
          label: label(e),
          markerEnd: { type: MarkerType.ArrowClosed },
          deletable: !e.fromInteractionId,
        },
      ];
    });
    // Buttons/hotspots with "go to scene" actions are branches too (read-only here).
    for (const it of doc.interactions) {
      const action = (it.config as { action?: { type: string; sceneId?: string } }).action;
      if (action?.type === 'scene' && action.sceneId && it.sceneId)
        edges.push({
          id: `action-${it.id}`,
          source: it.sceneId,
          target: action.sceneId,
          label: it.title ?? INTERACTION_LABELS[it.type],
          markerEnd: { type: MarkerType.ArrowClosed },
          deletable: false,
          style: { strokeDasharray: '4 3' },
        });
    }
    return { nodes, edges };
  }, [doc, issues]);

  const [nodes, setNodes, onNodesChange] = useNodesState<Node<SceneNodeData>>(derived.nodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(derived.edges);
  useEffect(() => setNodes(derived.nodes), [derived.nodes, setNodes]);
  useEffect(() => setEdges(derived.edges), [derived.edges, setEdges]);

  return (
    <div
      className="h-full min-h-80 w-full rounded-lg border border-border"
      data-testid="branch-graph"
    >
      <ReactFlow
        // Re-fit the view when scenes are added or removed (fitView only applies on mount).
        key={derived.nodes.length}
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        fitView
        deleteKeyCode={['Backspace', 'Delete']}
        onNodeDragStop={(_e, n) =>
          change((d) => ({
            ...d,
            scenes: d.scenes.map((s) =>
              s.id === n.id
                ? { ...s, posX: Math.round(n.position.x), posY: Math.round(n.position.y) }
                : s,
            ),
          }))
        }
        onConnect={(c) => {
          if (!c.source || !c.target || c.source === c.target) return;
          change((d) => ({
            ...d,
            edges: [
              ...d.edges.filter((e) => !(e.fromSceneId === c.source && !e.fromInteractionId)),
              { id: newId(), fromSceneId: c.source, toSceneId: c.target, label: 'then' },
            ],
          }));
        }}
        onEdgesDelete={(del) =>
          change((d) => ({ ...d, edges: d.edges.filter((e) => !del.some((x) => x.id === e.id)) }))
        }
        onNodesDelete={(del) =>
          change((d) => ({
            ...d,
            scenes: d.scenes.filter((s) => !del.some((n) => n.id === s.id)),
            edges: d.edges.filter(
              (e) => !del.some((n) => n.id === e.toSceneId || n.id === e.fromSceneId),
            ),
          }))
        }
      >
        <Background />
        <Controls />
      </ReactFlow>
    </div>
  );
}

export function BranchingPanel() {
  return (
    <div className="flex flex-col gap-4 p-3" aria-label="Branching">
      <SceneList />
      <div>
        <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          Checks
        </h3>
        <BranchIssues />
      </div>
    </div>
  );
}
