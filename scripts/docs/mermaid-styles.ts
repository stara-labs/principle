// Principle's local Stara templates. Preserve GitHub's theme and native SVG text.
const nativeLabels = `  htmlLabels: false
  flowchart:
    htmlLabels: false`;

const entity = '    .node .label-container { fill: #9a9aa414; stroke: #80808f; filter: none; }';
const attributes = `    .node path[stroke="none"] { fill: #9a9aa414; }
    .node path[fill="none"] { stroke: #80808f; }`;
const relationship = `    .edgeLabel .label { color-scheme: light dark; fill: #17171b; fill: light-dark(#17171b, #f4f4f6); }
    .edgeLabel rect.background { fill: #e9e9f8; fill: light-dark(#e9e9f8, #292840); rx: 4px; }`;

function config(...lines: string[]) {
  return ['---', 'config:', '  themeCSS: |', ...lines, '---'].join('\n');
}

// Generated views may mix tables with attributes and references to other views.
const databaseConfig = config(entity, attributes, relationship, nativeLabels);
const tableConfig = config(attributes, nativeLabels);
const relationshipConfig = config(entity, relationship, nativeLabels);
const sequenceConfig = config(
  '    rect.actor { fill: #9692f520; stroke: #7874e6; rx: 6px; ry: 6px; }',
  '    .actor-line { stroke: #80808f; }',
);

function flowConfig(labels: boolean, width = 240) {
  const rules = ['    .node .label-container { filter: none; }'];
  if (labels) rules.push('    .edgeLabel rect.background { opacity: 1; filter: contrast(1.25); rx: 4px; }');
  return config(...rules, nativeLabels, '    wrappingWidth: ' + width);
}

const defaultClass = 'classDef default fill:#9a9aa414,stroke:#80808f,stroke-width:1px,rx:6px,ry:6px';
const entryClass = 'classDef entry fill:#9692f520,stroke:#7874e6,stroke-width:2px,rx:6px,ry:6px,font-weight:500';

export { databaseConfig, tableConfig, relationshipConfig, sequenceConfig, flowConfig, defaultClass, entryClass };
