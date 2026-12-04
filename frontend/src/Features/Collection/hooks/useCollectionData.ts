import { useMemo, useCallback } from 'react';
import { eBooksTree, type TreeNodeData } from '@/src/Libs/Assets/treeData';
import { eresourceApi, type EResourceDepartment } from '@/src/Endpoints/eresourceApi';
import { cmsApi, type ManagedLink } from '@/src/Endpoints/cmsApi';
import { defaultExternalLinks } from '@/src/Libs/Assets/defaultLinks';
import { useAutoRefresh, useCachedQuery, usePersistentState } from '@/src/Hooks';
import { getErrorMessage } from '@/src/Libs/chunkUtils';
import {
  collectFiles,
  filterTree,
  sortTree,
  type TreeSortOrder,
} from '@/src/Libs/treeUtils';

export type CollectionSortOrder = TreeSortOrder;
export { collectFiles, filterTree, sortTree };

const isStringValue = (value: unknown): value is string => typeof value === 'string';

const isCollectionSortOrder = (value: unknown): value is CollectionSortOrder =>
  value === 'Folders First' || value === 'Files First' || value === 'A-Z' || value === 'Z-A';

const fallbackLinks: ManagedLink[] = defaultExternalLinks.map((link, idx) => ({
  id: -(idx + 1),
  name: link.name,
  url: link.url,
  category: link.category,
  order: idx,
  is_active: true,
}));

export function mapLinksToTree(links: ManagedLink[]): TreeNodeData[] {
  const groups: Record<string, ManagedLink[]> = {};
  links.forEach(link => {
    const group = link.category || 'Other Resources';
    if (!groups[group]) groups[group] = [];
    groups[group].push(link);
  });
  
  return Object.keys(groups).sort().map(group => ({
    name: group,
    type: 'folder' as const,
    children: groups[group].map(link => ({
      name: link.name,
      type: 'file' as const,
      path: link.url
    }))
  }));
}

export function resolveResourceFilePath(rawPath: string | null | undefined): string {
  if (!rawPath) return '';
  
  // If already a full URL (e.g. S3, Supabase, or external proxy)
  if (rawPath.startsWith('http://') || rawPath.startsWith('https://')) {
    try {
      const parsed = new URL(rawPath);
      if (parsed.pathname.startsWith('/media/')) {
        return parsed.pathname;
      }
    } catch {
      // ignore invalid URL format
    }
    return rawPath;
  }

  // Already prefixed
  if (rawPath.startsWith('/media/') || rawPath.startsWith('/assets/')) {
    return rawPath;
  }

  // Relative Django e_resources paths
  if (rawPath.startsWith('e_resources/')) {
    return `/media/${rawPath}`;
  }
  if (rawPath.startsWith('/e_resources/')) {
    return `/media${rawPath}`;
  }
  if (rawPath.startsWith('media/')) {
    return `/${rawPath}`;
  }

  return rawPath.startsWith('/') ? rawPath : `/${rawPath}`;
}

export function mapDepartmentsToTree(departments: EResourceDepartment[]): TreeNodeData[] {
  return departments.map(dept => ({
    name: dept.name,
    type: 'folder' as const,
    children: [
      ...mapDepartmentsToTree(dept.children || []),
      ...(dept.files || [])
        .filter(f => f.is_active)
        .map(f => ({
          name: f.name,
          type: 'file' as const,
          path: resolveResourceFilePath(f.file)
        }))
    ]
  })).filter(node => node.children && node.children.length > 0);
}

export const useCollectionData = (activeTab: string) => {
  const [searchQuery, setSearchQuery] = usePersistentState<string>(
    `public:collection:${activeTab}:search`,
    '',
    { validate: isStringValue },
  );
  const [sortOrder, setSortOrder] = usePersistentState<CollectionSortOrder>(
    `public:collection:${activeTab}:sort`,
    'Folders First',
    { validate: isCollectionSortOrder },
  );

  const {
    data: departmentsData,
    isLoading: loadingDepartments,
    error: departmentsError,
    refetch: refetchDepartments,
  } = useCachedQuery<EResourceDepartment[]>({
    key: 'public:eresources',
    fetcher: async () => {
      const res = await eresourceApi.getAllDepartments();
      return Array.isArray(res) ? res : [];
    },
    persistStorage: true,
    listenCmsUpdate: true,
  });

  const {
    data: linksData,
    isLoading: loadingLinks,
    error: linksError,
    refetch: refetchLinks,
  } = useCachedQuery<ManagedLink[]>({
    key: 'public:links',
    fetcher: async () => {
      const res = await cmsApi.getAllLinks();
      return Array.isArray(res) ? res.filter((l) => l.is_active) : [];
    },
    persistStorage: true,
    listenCmsUpdate: true,
  });

  const departments = useMemo(() => departmentsData ?? [], [departmentsData]);
  const onlineLinks = useMemo(() => linksData ?? [], [linksData]);
  const loadingResources = loadingDepartments || loadingLinks;
  const activeError = activeTab === 'online' ? linksError : departmentsError;
  const errorMsg: string | null = activeError ? getErrorMessage(activeError, 'Failed to load resources.') : null;

  const displayLinks = onlineLinks.length > 0 ? onlineLinks : fallbackLinks;

  const load = useCallback(async () => {
    await Promise.allSettled([refetchDepartments(true), refetchLinks(true)]);
  }, [refetchDepartments, refetchLinks]);

  useAutoRefresh(() => {
    void load();
  }, 30000);

  const localTree = useMemo(() => {
    const dynamic = mapDepartmentsToTree(departments);
    return dynamic.length > 0 ? dynamic : eBooksTree;
  }, [departments]);
  const onlineTree = useMemo(() => mapLinksToTree(onlineLinks), [onlineLinks]);

  const currentTree = activeTab === 'online' ? onlineTree : localTree;
  const allFiles = useMemo(() => collectFiles(currentTree), [currentTree]);
  const filteredTree = useMemo(() => {
    const filtered = filterTree(currentTree, searchQuery);
    return sortTree(filtered, sortOrder);
  }, [currentTree, searchQuery, sortOrder]);

  return {
    departments,
    onlineLinks,
    displayLinks,
    loadingResources,
    errorMsg,
    searchQuery,
    setSearchQuery,
    sortOrder,
    setSortOrder,
    allFiles,
    hasSourceResources: currentTree.length > 0,
    sourceCount: currentTree.length,
    filteredTree,
    load,
  };
};
