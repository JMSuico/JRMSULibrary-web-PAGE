import type { TreeNodeData } from './Assets/treeData';

export type TreeSortOrder = 'Folders First' | 'Files First' | 'A-Z' | 'Z-A';

export function collectFiles(nodes: readonly TreeNodeData[]): TreeNodeData[] {
  const files: TreeNodeData[] = [];
  for (const node of nodes) {
    if (node.type === 'file' && node.path) {
      files.push(node);
    }
    if (node.children) {
      files.push(...collectFiles(node.children));
    }
  }
  return files;
}

export function filterTree(nodes: readonly TreeNodeData[], query: string): TreeNodeData[] {
  const trimmed = query.trim();
  if (!trimmed) {
    return [...nodes];
  }
  const lowerQuery = trimmed.toLowerCase();

  return nodes
    .map((node): TreeNodeData | null => {
      const isMatch = node.name.toLowerCase().includes(lowerQuery);
      if (node.children) {
        const filteredChildren = filterTree(node.children, query);
        if (isMatch || filteredChildren.length > 0) {
          return { ...node, children: filteredChildren };
        }
        return null;
      }
      return isMatch ? node : null;
    })
    .filter((node): node is TreeNodeData => node !== null);
}

export function sortTree(nodes: readonly TreeNodeData[], order: TreeSortOrder): TreeNodeData[] {
  const sorted = nodes.map((node) => ({
    ...node,
    children: node.children ? sortTree(node.children, order) : undefined,
  }));

  return sorted.sort((a, b) => {
    if (order === 'Folders First') {
      if (a.type !== b.type) return a.type === 'folder' ? -1 : 1;
      return a.name.localeCompare(b.name);
    }
    if (order === 'Files First') {
      if (a.type !== b.type) return a.type === 'file' ? -1 : 1;
      return a.name.localeCompare(b.name);
    }

    const comp = a.name.localeCompare(b.name);
    return order === 'A-Z' ? comp : -comp;
  });
}

export function shouldRenderTreeView({
  sourceCount,
}: {
  sourceCount: number;
  isLoading: boolean;
}): boolean {
  return sourceCount > 0;
}
