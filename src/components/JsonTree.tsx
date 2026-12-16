import { useMemo, useState } from "react";

// ============================================================
// 轻量 JSON 树查看器：可折叠 + 按关键字过滤（命中自动展开）
// ============================================================

interface JsonNode {
  key: string;
  type: "object" | "array" | "leaf";
  /** 叶子：值的展示文本；容器：子项计数 */
  preview: string;
  children?: JsonNode[];
  /** 子树（含自身）是否命中过滤关键字 */
  hit?: boolean;
}

const PREVIEW_MAX = 160;

function buildNode(key: string, value: unknown, depth: number): JsonNode {
  if (value !== null && typeof value === "object" && depth < 32) {
    const entries = Array.isArray(value)
      ? value.map((v, i) => buildNode(String(i), v, depth + 1))
      : Object.entries(value as Record<string, unknown>).map(([k, v]) => buildNode(k, v, depth + 1));
    return {
      key,
      type: Array.isArray(value) ? "array" : "object",
      preview: `${Array.isArray(value) ? "[" : "{"}${entries.length}${Array.isArray(value) ? "]" : "}"}`,
      children: entries,
    };
  }
  const text = value === undefined ? "undefined" : JSON.stringify(value) ?? String(value);
  return {
    key,
    type: "leaf",
    preview: text.length > PREVIEW_MAX ? `${text.slice(0, PREVIEW_MAX)}…` : text,
  };
}

function markHits(node: JsonNode, filter: string): boolean {
  const self = node.preview.toLowerCase().includes(filter) || node.key.toLowerCase().includes(filter);
  const childHit = (node.children ?? []).reduce((acc, c) => markHits(c, filter) || acc, false);
  node.hit = self || childHit;
  return node.hit;
}

const NodeView: React.FC<{
  node: JsonNode;
  depth: number;
  filter: string;
  defaultOpenDepth: number;
}> = ({ node, depth, filter, defaultOpenDepth }) => {
  const [open, setOpen] = useState(depth < defaultOpenDepth);
  const isContainer = node.type !== "leaf" && (node.children?.length ?? 0) > 0;
  const expanded = filter ? true : open;

  if (filter && !node.hit) return null;

  if (!isContainer) {
    return (
      <div className="json-tree__row" style={{ paddingLeft: depth * 14 }}>
        <span className="json-tree__key">{node.key}</span>
        <span className="json-tree__colon">:</span>
        <span className={`json-tree__val ${valueClass(node.preview)}`}>{node.preview}</span>
      </div>
    );
  }

  return (
    <div className="json-tree__node">
      <div className="json-tree__row json-tree__row--toggle" style={{ paddingLeft: depth * 14 }} onClick={() => setOpen(!open)}>
        <span className={`json-tree__chevron ${expanded ? "is-open" : ""}`}>▸</span>
        <span className="json-tree__key">{node.key}</span>
        <span className="json-tree__colon">:</span>
        <span className="json-tree__count">{node.preview}</span>
      </div>
      {expanded && (
        <div className="json-tree__children">
          {(node.children ?? []).map((c) => (
            <NodeView key={c.key} node={c} depth={depth + 1} filter={filter} defaultOpenDepth={defaultOpenDepth} />
          ))}
        </div>
      )}
    </div>
  );
};

function valueClass(preview: string): string {
  if (preview === "null" || preview === "undefined") return "is-null";
  if (preview.startsWith('"')) return "is-str";
  if (preview === "true" || preview === "false") return "is-bool";
  return "is-num";
}

const JsonTree: React.FC<{ text: string; filter?: string }> = ({ text, filter = "" }) => {
  const root = useMemo<JsonNode | null>(() => {
    try {
      const parsed = JSON.parse(text) as unknown;
      const node = buildNode("$", parsed, 0);
      if (filter.trim()) markHits(node, filter.trim().toLowerCase());
      return node;
    } catch {
      return null;
    }
  }, [text, filter]);

  if (!root) {
    return <div className="session-detail__none">（JSON 解析失败，切回文本查看）</div>;
  }
  return (
    <div className="json-tree">
      {root.children ? (
        root.children.map((c) => <NodeView key={c.key} node={c} depth={0} filter={filter} defaultOpenDepth={2} />)
      ) : (
        <NodeView node={root} depth={0} filter={filter} defaultOpenDepth={2} />
      )}
    </div>
  );
};

export default JsonTree;
