import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import type { TreeNodeData } from '../Assets/treeData.ts';
import {
  filterTree,
  sortTree,
  shouldRenderTreeView,
} from '../treeUtils.ts';

const SAMPLE_TREE: TreeNodeData[] = [
  {
    name: 'CCS',
    type: 'folder',
    children: [
      {
        name: 'BS Computer Science',
        type: 'folder',
        children: [
          {
            name: 'Operating System Concepts.pdf',
            type: 'file',
            path: '/assets/os-concepts.pdf',
          },
          {
            name: 'Algorithms Unlocked.pdf',
            type: 'file',
            path: '/assets/algorithms.pdf',
          },
        ],
      },
    ],
  },
  {
    name: 'AGRI',
    type: 'folder',
    children: [
      {
        name: 'Organic Farming Handbook.pdf',
        type: 'file',
        path: '/assets/organic.pdf',
      },
    ],
  },
];

describe('Local Books TreeView search & render resilience', () => {
  it('keeps TreeView mounted when source tree has items even when search yields zero matches', () => {
    const filtered = filterTree(SAMPLE_TREE, 'xyznonexistentbook999');
    assert.deepEqual(filtered, []);
    assert.equal(
      shouldRenderTreeView({
        sourceCount: SAMPLE_TREE.length,
        isLoading: false,
      }),
      true,
    );
  });

  it('keeps TreeView mounted during background auto-refresh when filtered results are empty', () => {
    const filtered = filterTree(SAMPLE_TREE, 'unmatched-query');
    assert.equal(filtered.length, 0);
    assert.equal(
      shouldRenderTreeView({
        sourceCount: SAMPLE_TREE.length,
        isLoading: true,
      }),
      true,
    );
  });

  it('filters nested files case-insensitively and preserves ancestor folders for navigation', () => {
    const filtered = filterTree(SAMPLE_TREE, 'algorithms');
    const sorted = sortTree(filtered, 'Folders First');
    assert.equal(sorted.length, 1);
    assert.equal(sorted[0].name, 'CCS');
    assert.equal(sorted[0].children?.[0]?.name, 'BS Computer Science');
    assert.equal(sorted[0].children?.[0]?.children?.[0]?.name, 'Algorithms Unlocked.pdf');
  });

  it('CollectionPage does not unmount TreeView via filteredTree.length > 0', () => {
    const collectionPagePath = path.resolve(
      import.meta.dirname,
      '../../Pages/Collection/CollectionPage.tsx',
    );
    const source = fs.readFileSync(collectionPagePath, 'utf-8');
    assert.equal(
      source.includes('filteredTree.length > 0'),
      false,
      'CollectionPage.tsx must not gate TreeView visibility on filteredTree.length > 0',
    );
  });
});
