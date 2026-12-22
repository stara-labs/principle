// Principle's local Stara templates. Preserve GitHub's theme and native SVG text.
const nativeLabels = `  htmlLabels: false
  flowchart:
    htmlLabels: false
    wrappingWidth: 400`;
// Mermaid draws references without columns as plain nodes.
const erLabels = `${nativeLabels}
  er:
    minEntityWidth: 200`;

const entity = '    .node .label-container { fill: #9a9aa414; stroke: #80808f; }';
const attributes = `    .node path[stroke="none"] { fill: #9a9aa414; }
    .node path[fill="none"] { stroke: #80808f; }`;
// Match GitHub's canvas and mask three pixels of the connector on each side.
const edge = `    .edgeLabel .label text { color-scheme: light dark; fill: #4f4f58; fill: light-dark(#4f4f58, #c9c9d0); }
    .edgeLabel rect.background { color-scheme: light dark; color: #fff; color: light-dark(#fff, #0d1117); fill: currentColor; stroke: currentColor; stroke-width: 6px; opacity: 1; }`;

function config(...lines: string[]) {
  return ['---', 'config:', '  themeCSS: |', '    .node, .node *, .actor { filter: none !important; }', ...lines, '---'].join('\n');
}

// Generated views may mix tables with attributes and references to other views.
const databaseConfig = config(entity, attributes, edge, erLabels);
const tableConfig = config(attributes, erLabels);
const relationshipConfig = config(entity, edge, erLabels);
const sequenceConfig = config(
  '    rect.actor { fill: #9692f520; stroke: #7874e6; rx: 6px; ry: 6px; }',
  '    .actor-line { stroke: #80808f; }',
);

function flowConfig(labels: boolean) {
  // Mermaid measures text in .edgeLabels before it creates the individual .edgeLabel.
  const rules = labels ? [edge, '    .edgeLabels text { font-size: 14px; }'] : [];
  return config(...rules, nativeLabels);
}

const defaultClass = 'classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px';
const entryClass = 'classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500';

export { databaseConfig, tableConfig, relationshipConfig, sequenceConfig, flowConfig, defaultClass, entryClass };
