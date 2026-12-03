import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { cmsApi, PageContent, ManagedLink, ManagedFile } from '@/src/Endpoints/cmsApi';
import { Save, Plus, Trash2, Edit2, RefreshCw, X, Search, LayoutGrid, List } from 'lucide-react';
import {
  useCachedQuery,
  revalidateCacheByPrefix,
  useModalSafeCmsSync,
  usePagination,
  findPageForItemIndex,
  usePersistentState,
  useScrollRestoration,
  useToast,
  useUndoDelete,
} from '@/src/Hooks';
import { UndoDeleteToast } from '@/src/Components/Shared/UndoDeleteToast';
import { DragDropFileUpload } from '@/src/Components/Shared/DragDropFileUpload';
import { BlockTextEditor } from '@/src/Components/Shared/BlockTextEditor';
import { Pagination } from '@/src/Components/Shared/Pagination';
import { PAGE_SIZE_OPTIONS } from '@/src/Hooks/usePagination';
import { bulkApi } from '@/src/Endpoints/bulkApi';
import { dedupById, processInChunks } from '@/src/Libs/chunkUtils';
import { ResearchReferencesManager } from './ResearchReferencesManager';
import { PersonnelManager } from './PersonnelManager';
import { getImageUrl } from '@/src/Libs/apiClient';
import { ProgressiveImage } from '@/src/Components/Shared/ProgressiveImage';
import { compressUploadImageIfNeeded } from '@/src/Libs/imageUploadCompression';
import { enqueueUploadJob } from '@/src/Libs/uploadJobManager';

interface ContentBundle {
  contents: PageContent[];
  links: ManagedLink[];
  files: ManagedFile[];
}

type ContentTab = 'content' | 'links' | 'files' | 'org_structure' | 'personnel' | 'excellence' | 'research_references';

export function ContentManager() {
  const [activeTab, setActiveTab] = usePersistentState<ContentTab>('admin:content:activeTab', 'content', { storage: 'session' });
  const { showToast, upsertToast, updateToast, removeToast } = useToast();
  const [isRemoving, setIsRemoving] = useState(false);

  // Tab Dragging State
  const tabsContainerRef = useRef<HTMLDivElement>(null);
  const [isDraggingTabs, setIsDraggingTabs] = useState(false);
  const [startXTabs, setStartXTabs] = useState(0);
  const [scrollLeftTabs, setScrollLeftTabs] = useState(0);

  const onMouseDownTabs = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!tabsContainerRef.current) return;
    setIsDraggingTabs(true);
    setStartXTabs(e.pageX - tabsContainerRef.current.offsetLeft);
    setScrollLeftTabs(tabsContainerRef.current.scrollLeft);
    tabsContainerRef.current.style.cursor = 'grabbing';
  };

  const onMouseLeaveTabs = () => {
    setIsDraggingTabs(false);
    if (tabsContainerRef.current) tabsContainerRef.current.style.cursor = 'grab';
  };

  const onMouseUpTabs = () => {
    setIsDraggingTabs(false);
    if (tabsContainerRef.current) tabsContainerRef.current.style.cursor = 'grab';
  };

  const onMouseMoveTabs = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!isDraggingTabs || !tabsContainerRef.current) return;
    e.preventDefault();
    const x = e.pageX - tabsContainerRef.current.offsetLeft;
    const walk = (x - startXTabs) * 1.5;
    tabsContainerRef.current.scrollLeft = scrollLeftTabs - walk;
  };

  // Content State
  const [editedContents, setEditedContents] = useState<Record<string, string>>({});
  const [editingContentId, setEditingContentId] = useState<string | null>(null);
  const [isSavingContent, setIsSavingContent] = useState(false);

  // Link State
  const [isLinkModalOpen, setIsLinkModalOpen] = useState(false);
  const [editingLink, setEditingLink] = useState<ManagedLink | null>(null);
  const [isSavingLink, setIsSavingLink] = useState(false);
  const [draggedLinkId, setDraggedLinkId] = useState<number | null>(null);
  const [linksViewMode, setLinksViewMode] = usePersistentState<'table' | 'card'>('admin:content:links:viewMode', 'table', { storage: 'session' });
  const [selectedLinkIds, setSelectedLinkIds] = useState<Set<number>>(new Set());

  // File State
  const [isFileModalOpen, setIsFileModalOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [selectedFilePreviewUrl, setSelectedFilePreviewUrl] = useState<string | null>(null);
  const [fileUploadCategory, setFileUploadCategory] = useState<'Manual' | 'OrgStructure' | 'Excellence'>('Manual');
  const [isUploadingFile, setIsUploadingFile] = useState(false);
  const [viewingManualFile, setViewingManualFile] = useState<ManagedFile | null>(null);

  useEffect(() => {
    if (!selectedFile || !selectedFile.type.startsWith('image/')) {
      setSelectedFilePreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(selectedFile);
    setSelectedFilePreviewUrl(url);
    return () => {
      URL.revokeObjectURL(url);
    };
  }, [selectedFile]);

  const { undoState, triggerDelete, cancelDelete, executeNow } = useUndoDelete();

  const {
    data: cachedBundle,
    isLoading,
    error,
    refetch,
    mutate,
  } = useCachedQuery<ContentBundle>({
    key: 'admin:content',
    fetcher: async () => {
      const [contents, links, files] = await Promise.all([
        cmsApi.getAllContent(),
        cmsApi.getAllLinks(),
        cmsApi.getAllFiles(),
      ]);
      return { contents, links, files };
    },
    staleTimeMs: 60_000,
    persistStorage: true,
    listenCmsUpdate: false,
  });

  const { captureNow, highlightedId, setLastAnchorId, restoreNow } = useScrollRestoration({
    storageKey: 'admin:content',
    isReady: !isLoading,
  });

  const isCmsSyncBusy =
    editingContentId !== null ||
    isSavingContent ||
    isLinkModalOpen ||
    isSavingLink ||
    isFileModalOpen ||
    isUploadingFile ||
    Boolean(viewingManualFile) ||
    isRemoving ||
    Boolean(undoState?.isOpen);

  const { markLocalSave } = useModalSafeCmsSync({
    isBusy: isCmsSyncBusy,
    captureNow,
    restoreNow,
    onSync: () => refetch(),
  });

  useEffect(() => {
    if (error) {
      showToast(error.message || 'Failed to load data', 'error');
    }
  }, [error, showToast]);

  const bundle: ContentBundle = cachedBundle ?? { contents: [], links: [], files: [] };
  const bundleRef = useRef<ContentBundle>(bundle);
  bundleRef.current = bundle;

  const { contents, links, files } = bundle;

  const sortedLinks = useMemo(() => [...links].sort((a, b) => a.order - b.order), [links]);

  const linksPagination = usePagination<ManagedLink>({
    items: sortedLinks,
    pageSize: 10,
    storageKey: 'jrmsu_admin_content_links_page_size',
    pageStorageKey: 'admin:content:links:page',
  });

  const pendingLinkScrollIdRef = useRef<number | null>(null);

  const { setPage: setLinksPage, pageSize: linksPageSize, currentPage: linksCurrentPage } = linksPagination;

  useEffect(() => {
    const targetId = pendingLinkScrollIdRef.current;
    if (targetId === null || isLinkModalOpen) return;

    const matchIndex = sortedLinks.findIndex((l) => l.id === targetId);
    if (matchIndex === -1) {
      pendingLinkScrollIdRef.current = null;
      return;
    }

    const targetPage = findPageForItemIndex(matchIndex, linksPageSize);
    if (targetPage !== linksCurrentPage) {
      setLinksPage(targetPage);
      return;
    }

    pendingLinkScrollIdRef.current = null;
    const anchorId = `link:${targetId}`;
    setLastAnchorId(anchorId);
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        restoreNow(anchorId);
      });
    });
  }, [
    sortedLinks,
    isLinkModalOpen,
    linksPageSize,
    linksCurrentPage,
    setLinksPage,
    setLastAnchorId,
    restoreNow,
  ]);

  // --- Content Handlers ---
  const handleSaveContent = async (slug: string, content: string) => {
    if (isSavingContent) return;
    const anchorId = `section:${slug}`;
    captureNow(anchorId);
    setIsSavingContent(true);
    const toastId = `cms-content-${slug}-${Date.now()}`;
    upsertToast(toastId, `Saving section "${slug}"...`, 'loading');
    try {
      const updated = await cmsApi.updateContent(slug, { content });
      markLocalSave();
      mutate({
        ...bundleRef.current,
        contents: bundleRef.current.contents.map((c) => (c.slug === slug ? updated : c)),
      });
      revalidateCacheByPrefix('admin:content');
      setEditingContentId(null);
      updateToast(toastId, { message: 'Content saved successfully', type: 'success' });
      await refetch();
      setLastAnchorId(anchorId);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          restoreNow(anchorId);
        });
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to save content';
      updateToast(toastId, { message, type: 'error' });
    } finally {
      setIsSavingContent(false);
    }
  };

  // --- Link Handlers ---
  const handleSaveLink = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const payload = {
      name: fd.get('name') as string,
      url: fd.get('url') as string,
      category: fd.get('category') as string,
      order: parseInt(fd.get('order') as string, 10),
      is_active: fd.get('is_active') === 'on',
    };

    if (isSavingLink) return;
    captureNow(editingLink ? `link:${editingLink.id}` : null);
    setIsSavingLink(true);
    const toastId = `cms-link-${editingLink?.id ?? 'new'}-${Date.now()}`;
    upsertToast(toastId, `Saving link "${payload.name}"...`, 'loading');
    try {
      const savedLink = editingLink
        ? await cmsApi.updateLink(editingLink.id, payload)
        : await cmsApi.createLink(payload);
      markLocalSave();
      revalidateCacheByPrefix('admin:content');
      updateToast(toastId, {
        message: `Link ${editingLink ? 'updated' : 'created'} successfully`,
        type: 'success',
      });
      if (savedLink?.id != null) {
        pendingLinkScrollIdRef.current = savedLink.id;
      }
      setIsLinkModalOpen(false);
      await refetch();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to save link';
      updateToast(toastId, { message, type: 'error' });
    } finally {
      setIsSavingLink(false);
    }
  };

  const handleDeleteLink = (id: number) => {
    const linkToDelete = bundleRef.current.links.find((l) => l.id === id);
    if (!linkToDelete) return;

    captureNow(null);
    triggerDelete(
      linkToDelete.name,
      async () => {
        try {
          await cmsApi.deleteLink(id);
          markLocalSave();
          revalidateCacheByPrefix('admin:content');
        } catch (err: unknown) {
          mutate({ ...bundleRef.current, links: [...bundleRef.current.links, linkToDelete] });
          const message = err instanceof Error ? err.message : 'Failed to delete link';
          showToast(message, 'error');
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(`link:${id}`);
            });
          });
        }
      },
      () => {
        mutate({ ...bundleRef.current, links: [...bundleRef.current.links, linkToDelete] });
        showToast('Link restoration undone', 'success');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(`link:${id}`);
          });
        });
      },
    );
    mutate({ ...bundleRef.current, links: bundleRef.current.links.filter((l) => l.id !== id) });
  };

  const handleBulkDeleteLinks = () => {
    if (selectedLinkIds.size === 0) return;
    const idsToDelete = Array.from<number>(selectedLinkIds);
    const deleteIdSet = new Set(idsToDelete);
    const count = idsToDelete.length;
    const linksToDelete = bundleRef.current.links.filter((l) => deleteIdSet.has(l.id));

    captureNow(null);
    mutate({ ...bundleRef.current, links: bundleRef.current.links.filter((l) => !deleteIdSet.has(l.id)) });
    setSelectedLinkIds(new Set());

    triggerDelete(
      `${count} selected link(s)`,
      async () => {
        setIsRemoving(true);
        const toastId = showToast(`Removing ${count} link(s)...`, 'loading');
        try {
          const res = await bulkApi.delete('CMS_LINK', idsToDelete);
          markLocalSave();
          revalidateCacheByPrefix('admin:content');
          revalidateCacheByPrefix('admin:recycle-bin');
          revalidateCacheByPrefix('public:content');
          const deletedCount = res?.deleted_count ?? count;
          const errorCount = res?.error_count ?? 0;
          if (errorCount > 0) {
            await refetch();
            showToast(
              `Removed ${deletedCount} link(s) to Recycle Bin; ${errorCount} failed`,
              deletedCount > 0 ? 'warning' : 'error',
            );
          } else {
            showToast(`Removed ${deletedCount} link(s) to Recycle Bin`, 'success');
          }
        } catch {
          mutate({
            ...bundleRef.current,
            links: dedupById([...bundleRef.current.links, ...linksToDelete]),
          });
          showToast('Failed to remove selected links', 'error');
        } finally {
          setIsRemoving(false);
          removeToast(toastId);
        }
      },
      () => {
        mutate({
          ...bundleRef.current,
          links: dedupById([...bundleRef.current.links, ...linksToDelete]),
        });
        showToast('Bulk link restoration undone', 'success');
      },
    );
  };

  const handleSeedDefaultLinks = async () => {
    try {
      captureNow(null);
      const res = await cmsApi.importDefaultLinks();
      showToast(res.message, res.imported > 0 ? 'success' : 'info');
      if (res.imported > 0) {
        markLocalSave();
        revalidateCacheByPrefix('admin:content');
        await refetch();
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(null);
          });
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to import default links';
      showToast(message, 'error');
    }
  };

  const handleSeedDefaultTexts = async () => {
    try {
      captureNow(null);
      const res = await cmsApi.importDefaultTexts();
      showToast(res.message, res.imported > 0 ? 'success' : 'info');
      if (res.imported > 0) {
        markLocalSave();
        revalidateCacheByPrefix('admin:content');
        await refetch();
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(null);
          });
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to import default texts';
      showToast(message, 'error');
    }
  };

  const handleDragStart = (e: React.DragEvent, id: number) => {
    setDraggedLinkId(id);
    e.dataTransfer.effectAllowed = 'move';
  };

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  };

  const handleDrop = async (e: React.DragEvent, targetId: number) => {
    e.preventDefault();
    if (draggedLinkId === null || draggedLinkId === targetId) return;

    const currentSorted = [...bundleRef.current.links].sort((a, b) => a.order - b.order);
    const draggedIdx = currentSorted.findIndex((l) => l.id === draggedLinkId);
    const targetIdx = currentSorted.findIndex((l) => l.id === targetId);

    if (draggedIdx === -1 || targetIdx === -1) return;

    const newLinks = [...currentSorted];
    const [draggedItem] = newLinks.splice(draggedIdx, 1);
    newLinks.splice(targetIdx, 0, draggedItem);

    const updatedLinks = newLinks.map((l, idx) => ({ ...l, order: idx + 1 }));
    mutate({ ...bundleRef.current, links: updatedLinks });

    const toastId = `cms-link-order-${Date.now()}`;
    upsertToast(toastId, 'Updating link sequence...', 'loading');
    try {
      await processInChunks(
        updatedLinks,
        4,
        (l) => cmsApi.updateLink(l.id, { order: l.order }),
        () => {},
      );
      markLocalSave();
      revalidateCacheByPrefix('admin:content');
      updateToast(toastId, { message: 'Sequence updated successfully', type: 'success' });
    } catch {
      updateToast(toastId, { message: 'Failed to update sequence', type: 'error' });
      await refetch();
    }
    setDraggedLinkId(null);
  };

  // --- File Handlers ---
  const handleUploadFile = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedFile) {
      showToast('Please select a file to upload', 'error');
      return;
    }
    if (isUploadingFile) return;
    captureNow(null);
    setIsUploadingFile(true);

    const fd = new FormData(e.currentTarget);
    const fileLabel = String(fd.get('name') ?? selectedFile.name ?? 'CMS File').trim() || selectedFile.name;
    const isRasterImage =
      selectedFile.type.startsWith('image/') && !selectedFile.name.toLowerCase().endsWith('.svg');
    const preparedFile = isRasterImage
      ? await compressUploadImageIfNeeded(selectedFile)
      : selectedFile;
    fd.append('file', preparedFile);

    await enqueueUploadJob({
      module: 'content',
      endpoint: '/managed-files/',
      method: 'POST',
      formData: fd,
      label: `file "${fileLabel}"`,
      revalidatePrefixes: ['admin:content', 'public:content', 'admin:dashboard'],
      onSuccess: async (result) => {
        const savedFile = result as ManagedFile | null;
        markLocalSave();
        revalidateCacheByPrefix('admin:content');
        await refetch();
        if (savedFile?.id != null) {
          const anchorId = `file:${savedFile.id}`;
          setLastAnchorId(anchorId);
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(anchorId);
            });
          });
        }
      },
      onError: () => {
        void refetch();
      },
    });

    setIsUploadingFile(false);
    setIsFileModalOpen(false);
    setSelectedFile(null);
  };

  const handleDeleteFile = (id: number) => {
    const fileToDelete = bundleRef.current.files.find((f) => f.id === id);
    if (!fileToDelete) return;

    captureNow(null);
    triggerDelete(
      fileToDelete.name,
      async () => {
        try {
          await cmsApi.deleteFile(id);
          markLocalSave();
          revalidateCacheByPrefix('admin:content');
        } catch (err: unknown) {
          mutate({ ...bundleRef.current, files: [...bundleRef.current.files, fileToDelete] });
          const message = err instanceof Error ? err.message : 'Failed to delete file';
          showToast(message, 'error');
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(`file:${id}`);
            });
          });
        }
      },
      () => {
        mutate({ ...bundleRef.current, files: [...bundleRef.current.files, fileToDelete] });
        showToast('File restoration undone', 'success');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(`file:${id}`);
          });
        });
      },
    );
    mutate({ ...bundleRef.current, files: bundleRef.current.files.filter((f) => f.id !== id) });
  };

  if (isLoading && !cachedBundle) {
    return <div className="p-8 text-center text-gray-500">Loading CMS...</div>;
  }

  return (
    <>
      <div className="admin-content__header">
        <h1>Content Manager</h1>
        <p>Manage the dynamic content, external links, and manual files.</p>
      </div>

      <div className="admin-table-wrapper" style={{ padding: 0 }}>
        {/* Tabs */}
        <div
          ref={tabsContainerRef}
          onMouseDown={onMouseDownTabs}
          onMouseLeave={onMouseLeaveTabs}
          onMouseUp={onMouseUpTabs}
          onMouseMove={onMouseMoveTabs}
          style={{
            display: 'flex',
            borderBottom: '1px solid var(--color-surface-container-highest)',
            overflowX: 'auto',
            whiteSpace: 'nowrap',
            WebkitOverflowScrolling: 'touch',
            cursor: 'grab',
          }}
          className="custom-scrollbar"
        >
          <button
            onClick={() => setActiveTab('content')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'content' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'content' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            Page Text Content
          </button>
          <button
            onClick={() => setActiveTab('links')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'links' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'links' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            External Links
          </button>
          <button
            onClick={() => setActiveTab('files')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'files' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'files' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            Manual Files
          </button>
          <button
            onClick={() => setActiveTab('org_structure')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'org_structure' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'org_structure' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            Org Structure
          </button>
          <button
            onClick={() => setActiveTab('personnel')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'personnel' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'personnel' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            Library Personnel
          </button>
          <button
            onClick={() => setActiveTab('excellence')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'excellence' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'excellence' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            Excellence in Information
          </button>
          <button
            onClick={() => setActiveTab('research_references')}
            style={{ padding: '16px 24px', fontWeight: 600, borderBottom: activeTab === 'research_references' ? '2px solid var(--color-navy)' : 'none', color: activeTab === 'research_references' ? 'var(--color-navy)' : 'var(--color-gray-500)' }}
          >
            Research References
          </button>
        </div>

        {/* Tab Content */}
        <div style={{ padding: '24px' }}>
          {activeTab === 'content' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
              <div className="flex justify-end">
                <button
                  className="admin-btn admin-btn--primary flex items-center gap-2"
                  style={{ background: 'var(--color-navy-mid)' }}
                  onClick={handleSeedDefaultTexts}
                >
                  <RefreshCw size={16} /> Import Defaults
                </button>
              </div>
              {contents.map((item) => (
                <div
                  key={item.id}
                  data-cache-anchor-id={`section:${item.slug}`}
                  className={highlightedId === `section:${item.slug}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                  style={{ border: '1px solid var(--color-surface-container-highest)', padding: '16px', borderRadius: '8px' }}
                >
                  <h3 style={{ fontSize: '16px', fontWeight: 600, marginBottom: '8px' }}>{item.title}</h3>
                  <div className="mb-3">
                    {editingContentId === item.slug ? (
                      <BlockTextEditor
                        key={item.slug}
                        value={editedContents[item.slug] ?? item.content}
                        onChange={(v) => setEditedContents((prev) => ({ ...prev, [item.slug]: v }))}
                        id={`content-${item.slug}`}
                      />
                    ) : (
                      <div className="p-4 bg-gray-50 border border-gray-100 rounded-lg text-sm text-gray-700 min-h-[100px]" dangerouslySetInnerHTML={{ __html: item.content }} />
                    )}
                  </div>
                  <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                    {editingContentId === item.slug ? (
                      <div className="flex gap-2">
                        <button
                          className="admin-btn admin-btn--outline flex items-center gap-2"
                          onClick={() => {
                            setEditingContentId(null);
                            setEditedContents((prev) => {
                              const newC = { ...prev };
                              delete newC[item.slug];
                              return newC;
                            });
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          className="admin-btn admin-btn--primary flex items-center gap-2"
                          disabled={isSavingContent}
                          onClick={async () => {
                            const val = editedContents[item.slug] ?? item.content;
                            await handleSaveContent(item.slug, val);
                          }}
                        >
                          {isSavingContent ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> : <Save size={16} />} Save Changes
                        </button>
                      </div>
                    ) : (
                      <button
                        className="admin-btn admin-btn--primary flex items-center gap-2"
                        onClick={() => {
                          setEditingContentId(item.slug);
                        }}
                      >
                        <Edit2 size={16} /> Edit
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'links' && (() => {
            const currentLinks = linksPagination.paginatedItems;
            const allLinksSelected =
              sortedLinks.length > 0 && sortedLinks.every((l) => selectedLinkIds.has(l.id));

            return (
              <div>
                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4">
                  <div className="flex items-center gap-2 bg-gray-100 p-1 rounded-lg">
                    <button
                      onClick={() => setLinksViewMode('table')}
                      className={`p-1.5 rounded flex items-center justify-center transition-colors ${linksViewMode === 'table' ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                      title="Table View"
                    >
                      <List size={18} />
                    </button>
                    <button
                      onClick={() => setLinksViewMode('card')}
                      className={`p-1.5 rounded flex items-center justify-center transition-colors ${linksViewMode === 'card' ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
                      title="Card View"
                    >
                      <LayoutGrid size={18} />
                    </button>
                  </div>
                  <div className="flex gap-2 w-full sm:w-auto">
                    <button
                      className="admin-btn admin-btn--secondary text-sm w-full sm:w-auto"
                      onClick={() => {
                        if (allLinksSelected || (selectedLinkIds.size > 0 && sortedLinks.length === 0)) {
                          setSelectedLinkIds(new Set());
                        } else {
                          setSelectedLinkIds(new Set(sortedLinks.map((l) => l.id)));
                        }
                      }}
                      disabled={isRemoving || (sortedLinks.length === 0 && selectedLinkIds.size === 0)}
                    >
                      {allLinksSelected || (selectedLinkIds.size > 0 && sortedLinks.length === 0)
                        ? 'Unselect All'
                        : `Select All (${sortedLinks.length})`}
                    </button>
                    {selectedLinkIds.size > 0 && (
                      <button
                        className="admin-btn w-full sm:w-auto"
                        style={{ background: isRemoving ? 'var(--color-gray-400)' : 'var(--color-red-600)', color: 'white', border: 'none' }}
                        onClick={handleBulkDeleteLinks}
                        disabled={isRemoving}
                      >
                        <Trash2 size={16} /> Remove Selected ({selectedLinkIds.size})
                      </button>
                    )}
                    <button
                      className="admin-btn admin-btn--primary flex items-center gap-2 w-full sm:w-auto justify-center"
                      style={{ background: 'var(--color-navy-mid)' }}
                      onClick={handleSeedDefaultLinks}
                    >
                      <RefreshCw size={16} /> Import Defaults
                    </button>
                    <button
                      className="admin-btn admin-btn--primary flex items-center gap-2 w-full sm:w-auto justify-center"
                      onClick={() => { setEditingLink(null); setIsLinkModalOpen(true); }}
                    >
                      <Plus size={16} /> Add Link
                    </button>
                  </div>
                </div>

                {linksViewMode === 'table' ? (
                  <div className="admin-table-scroll">
                    <table className="admin-table min-w-full">
                      <thead>
                        <tr>
                          <th style={{ width: '40px', textAlign: 'center' }}>
                            <input
                              type="checkbox"
                              checked={currentLinks.length > 0 && currentLinks.every((l) => selectedLinkIds.has(l.id))}
                              disabled={isRemoving}
                              onChange={(e) => {
                                const newSelected = new Set(selectedLinkIds);
                                if (e.target.checked) currentLinks.forEach((l) => newSelected.add(l.id));
                                else currentLinks.forEach((l) => newSelected.delete(l.id));
                                setSelectedLinkIds(newSelected);
                              }}
                            />
                          </th>
                          <th>Name</th>
                          <th>URL</th>
                          <th>Category</th>
                          <th>Order</th>
                          <th>Status</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentLinks.map((link) => {
                          const isHighlighted = highlightedId === `link:${link.id}`;
                          return (
                          <tr
                            key={link.id}
                            data-cache-anchor-id={`link:${link.id}`}
                            draggable
                            onDragStart={(e) => handleDragStart(e, link.id)}
                            onDragOver={handleDragOver}
                            onDrop={(e) => handleDrop(e, link.id)}
                            style={{ cursor: 'move', backgroundColor: isHighlighted ? undefined : (selectedLinkIds.has(link.id) ? 'var(--color-blue-50)' : (draggedLinkId === link.id ? 'var(--color-blue-50)' : undefined)) }}
                            className={`${draggedLinkId === link.id ? 'opacity-50' : ''} ${isHighlighted ? 'ring-2 ring-amber-400 bg-amber-50/40' : ''}`.trim()}
                          >
                            <td style={{ textAlign: 'center' }}>
                              <input
                                type="checkbox"
                                checked={selectedLinkIds.has(link.id)}
                                disabled={isRemoving}
                                onChange={(e) => {
                                  const newSelected = new Set(selectedLinkIds);
                                  if (e.target.checked) newSelected.add(link.id);
                                  else newSelected.delete(link.id);
                                  setSelectedLinkIds(newSelected);
                                }}
                              />
                            </td>
                            <td style={{ fontWeight: 500 }}>
                              <div className="flex items-center gap-2">
                                <span className="material-symbols-outlined text-gray-400" style={{ cursor: 'grab' }}>drag_indicator</span>
                                {link.name}
                              </div>
                            </td>
                            <td><a href={link.url} target="_blank" rel="noreferrer" style={{ color: 'var(--color-navy)' }} className="break-all line-clamp-1">{link.url}</a></td>
                            <td><span className="admin-badge admin-badge--info">{link.category}</span></td>
                            <td>{link.order}</td>
                            <td>
                              <span className={`admin-badge ${link.is_active ? 'admin-badge--success' : 'admin-badge--error'}`}>
                                {link.is_active ? 'Active' : 'Inactive'}
                              </span>
                            </td>
                            <td style={{ display: 'flex', gap: '8px' }}>
                              <button onClick={() => { setEditingLink(link); setIsLinkModalOpen(true); }} style={{ padding: '6px', backgroundColor: 'color-mix(in srgb, var(--color-blue) 10%, transparent)', color: 'var(--color-blue)', borderRadius: '4px' }}><Edit2 size={16} /></button>
                              <button onClick={() => handleDeleteLink(link.id)} style={{ padding: '6px', backgroundColor: 'var(--color-red-50)', color: 'var(--color-red-700)', borderRadius: '4px' }}><Trash2 size={16} /></button>
                            </td>
                          </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                    {currentLinks.map((link) => (
                      <div
                        key={link.id}
                        data-cache-anchor-id={`link:${link.id}`}
                        className={`border border-gray-200 rounded-xl p-4 bg-white shadow-sm flex flex-col gap-3 relative transition-all hover:shadow-md hover:border-blue-100 group ${highlightedId === `link:${link.id}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : ''}`}
                        style={{ border: selectedLinkIds.has(link.id) ? '2px solid var(--color-navy)' : undefined }}
                        draggable
                        onDragStart={(e) => handleDragStart(e, link.id)}
                        onDragOver={handleDragOver}
                        onDrop={(e) => handleDrop(e, link.id)}
                      >
                        <div style={{ position: 'absolute', top: 12, left: 12, zIndex: 10 }}>
                          <input
                            type="checkbox"
                            style={{ width: 16, height: 16, cursor: 'pointer' }}
                            checked={selectedLinkIds.has(link.id)}
                            onChange={(e) => {
                              const newSelected = new Set(selectedLinkIds);
                              if (e.target.checked) newSelected.add(link.id);
                              else newSelected.delete(link.id);
                              setSelectedLinkIds(newSelected);
                            }}
                          />
                        </div>
                        <div className="flex justify-between items-start pl-8">
                          <div className="flex items-center gap-2">
                            <span className="material-symbols-outlined text-gray-300 cursor-grab opacity-0 group-hover:opacity-100 transition-opacity absolute -left-2 bg-white rounded-full shadow-sm" title="Drag to reorder">drag_indicator</span>
                            <h3 className="font-bold text-gray-900 text-lg line-clamp-1 pl-2">{link.name}</h3>
                          </div>
                          <span className={`admin-badge text-[10px] px-2 py-0.5 ${link.is_active ? 'admin-badge--success' : 'admin-badge--error'}`}>
                            {link.is_active ? 'Active' : 'Inactive'}
                          </span>
                        </div>

                        <div className="text-sm text-gray-500 flex items-center gap-1">
                          <span className="font-medium text-gray-700 w-16">Category:</span>
                          <span className="truncate">{link.category}</span>
                        </div>
                        <div className="text-sm text-gray-500 flex items-center gap-1">
                          <span className="font-medium text-gray-700 w-16">Order:</span>
                          <span>{link.order}</span>
                        </div>
                        <div className="text-sm text-gray-500 flex flex-col gap-1 mt-1">
                          <span className="font-medium text-gray-700">URL:</span>
                          <a href={link.url} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline break-all bg-gray-50 p-2 rounded text-xs">{link.url}</a>
                        </div>

                        <div className="flex gap-2 mt-auto pt-4 border-t border-gray-100">
                          <button onClick={() => { setEditingLink(link); setIsLinkModalOpen(true); }} className="flex-1 flex items-center justify-center gap-2 py-1.5 bg-blue-50 text-blue-700 rounded-md hover:bg-blue-100 transition-colors text-sm font-medium">
                            <Edit2 size={14} /> Edit
                          </button>
                          <button onClick={() => handleDeleteLink(link.id)} className="flex-1 flex items-center justify-center gap-2 py-1.5 bg-red-50 text-red-700 rounded-md hover:bg-red-100 transition-colors text-sm font-medium">
                            <Trash2 size={14} /> Delete
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {linksPagination.totalItems > 0 && (
                  <div className="mt-6 border-t border-gray-100 pt-4">
                    <Pagination
                      currentPage={linksPagination.currentPage}
                      totalPages={linksPagination.totalPages}
                      onPageChange={linksPagination.setPage}
                      totalItems={linksPagination.totalItems}
                      itemsPerPage={linksPagination.pageSize}
                      onPageSizeChange={linksPagination.setPageSize}
                      pageSizeOptions={PAGE_SIZE_OPTIONS}
                    />
                  </div>
                )}
              </div>
            );
          })()}

          {activeTab === 'files' && (() => {
            const manualFiles = files.filter((f) => f.category === 'Manual');
            return (
              <div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
                  <button
                    className={`admin-btn flex items-center gap-2 ${manualFiles.length >= 1 ? 'bg-blue-300 text-white cursor-not-allowed border-none opacity-70' : 'admin-btn--primary'}`}
                    onClick={() => {
                      if (manualFiles.length < 1) {
                        setFileUploadCategory('Manual');
                        setIsFileModalOpen(true);
                      }
                    }}
                    disabled={manualFiles.length >= 1}
                    title={manualFiles.length >= 1 ? 'Only 1 manual file allowed. Please delete the existing one first to upload a new one.' : ''}
                  >
                    {manualFiles.length >= 1 ? 'Maximum 1 file reached' : <><Plus size={16} /> Upload File</>}
                  </button>
                </div>
                <div className="admin-table-scroll">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>File URL</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {manualFiles.map((file) => (
                        <tr
                          key={file.id}
                          data-cache-anchor-id={`file:${file.id}`}
                          className={highlightedId === `file:${file.id}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                        >
                          <td style={{ fontWeight: 500 }}>{file.name}</td>
                          <td><a href={file.file} target="_blank" rel="noreferrer" style={{ color: 'var(--color-navy)' }}>Download</a></td>
                          <td>
                            <span className={`admin-badge ${file.is_active ? 'admin-badge--success' : 'admin-badge--error'}`}>
                              {file.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '8px' }}>
                              <button onClick={() => setViewingManualFile(file)} style={{ padding: '6px', backgroundColor: 'var(--color-blue-50)', color: 'var(--color-blue-700)', borderRadius: '4px' }} title="Preview File"><Search size={16} /></button>
                              <button onClick={() => handleDeleteFile(file.id)} style={{ padding: '6px', backgroundColor: 'var(--color-red-50)', color: 'var(--color-red-700)', borderRadius: '4px' }} title="Delete File"><Trash2 size={16} /></button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {activeTab === 'org_structure' && (() => {
            const orgFiles = files.filter((f) => f.category === 'OrgStructure');
            return (
              <div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
                  <button
                    className={`admin-btn flex items-center gap-2 ${orgFiles.length >= 1 ? 'bg-blue-300 text-white cursor-not-allowed border-none opacity-70' : 'admin-btn--primary'}`}
                    onClick={() => {
                      if (orgFiles.length < 1) {
                        setFileUploadCategory('OrgStructure');
                        setIsFileModalOpen(true);
                      }
                    }}
                    disabled={orgFiles.length >= 1}
                    title={orgFiles.length >= 1 ? 'Maximum 1 image reached. Please delete the current image to upload a new one.' : 'Upload Image'}
                  >
                    <Plus size={16} /> Add Image (Max 1)
                  </button>
                </div>
                <div className="admin-table-scroll">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Preview</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {orgFiles.length === 0 ? (
                        <tr>
                          <td colSpan={4} style={{ textAlign: 'center', padding: '24px', color: 'var(--color-gray-500)' }}>
                            No organizational structure file uploaded yet. Click "Add Image" above to upload.
                          </td>
                        </tr>
                      ) : (
                        orgFiles.map((file) => (
                          <tr
                            key={file.id}
                            data-cache-anchor-id={`file:${file.id}`}
                            className={highlightedId === `file:${file.id}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                          >
                            <td style={{ fontWeight: 500 }}>{file.name}</td>
                            <td>
                              <ProgressiveImage src={file.file} alt={file.name} className="h-16 w-auto object-contain rounded border border-gray-200" hideOnError />
                            </td>
                            <td>
                              <span className={`admin-badge ${file.is_active ? 'admin-badge--success' : 'admin-badge--error'}`}>
                                {file.is_active ? 'Active' : 'Inactive'}
                              </span>
                            </td>
                            <td>
                              <div style={{ display: 'flex', gap: '8px' }}>
                                <button onClick={() => setViewingManualFile(file)} style={{ padding: '6px', backgroundColor: 'var(--color-blue-50)', color: 'var(--color-blue-700)', borderRadius: '4px' }} title="Preview File"><Search size={16} /></button>
                                <button onClick={() => handleDeleteFile(file.id)} style={{ padding: '6px', backgroundColor: 'var(--color-red-50)', color: 'var(--color-red-700)', borderRadius: '4px' }} title="Delete File"><Trash2 size={16} /></button>
                              </div>
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {activeTab === 'excellence' && (() => {
            const excellenceFiles = files.filter((f) => f.category === 'Excellence');
            return (
              <div>
                <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
                  <button
                    className={`admin-btn flex items-center gap-2 ${excellenceFiles.length >= 1 ? 'bg-blue-300 text-white cursor-not-allowed border-none opacity-70' : 'admin-btn--primary'}`}
                    onClick={() => {
                      if (excellenceFiles.length < 1) {
                        setFileUploadCategory('Excellence');
                        setIsFileModalOpen(true);
                      }
                    }}
                    disabled={excellenceFiles.length >= 1}
                    title={excellenceFiles.length >= 1 ? 'Maximum 1 image reached. Please delete the existing one first to upload a new one.' : 'Upload Image'}
                  >
                    {excellenceFiles.length >= 1 ? 'Maximum 1 image reached' : <><Plus size={16} /> Upload Image</>}
                  </button>
                </div>
                <div className="admin-table-scroll">
                  <table className="admin-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Preview</th>
                        <th>Status</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {excellenceFiles.map((file) => (
                        <tr
                          key={file.id}
                          data-cache-anchor-id={`file:${file.id}`}
                          className={highlightedId === `file:${file.id}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                        >
                          <td style={{ fontWeight: 500 }}>{file.name}</td>
                          <td>
                            <ProgressiveImage src={file.file} alt={file.name} className="h-16 w-auto object-contain rounded border border-gray-200" hideOnError />
                          </td>
                          <td>
                            <span className={`admin-badge ${file.is_active ? 'admin-badge--success' : 'admin-badge--error'}`}>
                              {file.is_active ? 'Active' : 'Inactive'}
                            </span>
                          </td>
                          <td>
                            <div style={{ display: 'flex', gap: '8px' }}>
                              <button onClick={() => setViewingManualFile(file)} style={{ padding: '6px', backgroundColor: 'var(--color-blue-50)', color: 'var(--color-blue-700)', borderRadius: '4px' }} title="Preview File"><Search size={16} /></button>
                              <button onClick={() => handleDeleteFile(file.id)} style={{ padding: '6px', backgroundColor: 'var(--color-red-50)', color: 'var(--color-red-700)', borderRadius: '4px' }} title="Delete File"><Trash2 size={16} /></button>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}

          {activeTab === 'research_references' && (
            <ResearchReferencesManager active={activeTab === 'research_references'} />
          )}

          <PersonnelManager active={activeTab === 'personnel'} />
        </div>
      </div>

      {/* Link Modal */}
      {isLinkModalOpen && createPortal(
        <div className="fixed backdrop-blur-sm inset-0 bg-black/60 flex items-center justify-center p-4 z-[9999] animate-modal-overlay">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh] animate-modal-card">
            <div className="p-4 border-b border-gray-100 flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-900">{editingLink ? 'Edit Link' : 'Add Link'}</h2>
              <button
                type="button"
                disabled={isSavingLink}
                onClick={() => { if (!isSavingLink) setIsLinkModalOpen(false); }}
                className="text-gray-400 hover:text-gray-600 disabled:opacity-40 cursor-pointer"
              >×</button>
            </div>
            <form onSubmit={handleSaveLink} className="p-4 flex flex-col gap-4 overflow-y-auto">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Name</label>
                <input required type="text" name="name" maxLength={200} defaultValue={editingLink?.name || ''} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">URL</label>
                <input required type="url" name="url" maxLength={500} defaultValue={editingLink?.url || ''} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Category (e.g. 'Open Access Journals', 'Resources')</label>
                <input required type="text" name="category" maxLength={100} defaultValue={editingLink?.category || ''} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Order Index</label>
                <input required type="number" name="order" defaultValue={editingLink?.order || 0} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <label className="flex items-center gap-2 cursor-pointer mt-2">
                <input type="checkbox" name="is_active" defaultChecked={editingLink ? editingLink.is_active : true} className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-600" />
                <span className="text-sm font-medium text-gray-700">Link is Active</span>
              </label>
              <div className="flex justify-end gap-2 mt-4 pt-4 border-t border-gray-100">
                <button type="button" onClick={() => setIsLinkModalOpen(false)} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg" disabled={isSavingLink}>Cancel</button>
                <button type="submit" className="px-4 py-2 text-sm font-medium text-white bg-blue-900 rounded-lg flex items-center gap-2" disabled={isSavingLink}>
                  {isSavingLink ? (
                    <>
                      <div className="w-4 h-4 border-2 border-white border-t-transparent rounded-full animate-spin" />
                      Saving...
                    </>
                  ) : 'Save'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}

      {viewingManualFile && createPortal(
        <div className="fixed backdrop-blur-sm inset-0 bg-black/60 flex items-center justify-center p-4 z-[9999] animate-modal-overlay" onClick={() => setViewingManualFile(null)}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-4xl h-[85vh] overflow-hidden flex flex-col animate-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-gray-100 flex items-center justify-between bg-gray-50">
              <h2 className="text-lg font-bold text-gray-900 truncate">Preview: {viewingManualFile.name}</h2>
              <button onClick={() => setViewingManualFile(null)} className="text-gray-400 hover:text-gray-600 bg-white p-1.5 rounded shadow-sm border border-gray-200 cursor-pointer transition-colors hover:bg-gray-100">
                <X size={16} />
              </button>
            </div>
            <div className="flex-1 bg-gray-100 overflow-hidden relative">
              {viewingManualFile.file.toLowerCase().endsWith('.pdf') ? (
                <object data={getImageUrl(viewingManualFile.file)} type="application/pdf" className="w-full h-full border-none bg-white">
                  <div className="w-full h-full flex flex-col items-center justify-center gap-4 text-gray-500 p-6">
                    <span className="material-symbols-outlined text-6xl opacity-30">description</span>
                    <p className="text-lg text-center">PDF preview unavailable — the file may have been lost after a server restart.</p>
                    <a href={getImageUrl(viewingManualFile.file)} target="_blank" rel="noreferrer" className="admin-btn admin-btn--primary px-6 py-2">Try Download</a>
                  </div>
                </object>
              ) : viewingManualFile.file.match(/\.(jpeg|jpg|gif|png|webp|svg)$/i) ? (
                <div className="w-full h-full flex items-center justify-center p-4 bg-gray-200">
                  <img src={getImageUrl(viewingManualFile.file)} alt="Preview" className="max-w-full max-h-full object-contain shadow-lg rounded" onError={(e) => { e.currentTarget.style.display = 'none'; }} />
                </div>
              ) : (
                <div className="w-full h-full flex flex-col items-center justify-center gap-4 text-gray-500">
                  <span className="material-symbols-outlined text-6xl opacity-30">description</span>
                  <p className="text-lg">Browser preview is not available for this file type.</p>
                  <a href={getImageUrl(viewingManualFile.file)} target="_blank" rel="noreferrer" className="admin-btn admin-btn--primary px-6 py-2">Download File</a>
                </div>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}

      {/* File Modal */}
      {isFileModalOpen && createPortal(
        <div className="fixed backdrop-blur-sm inset-0 bg-black/60 flex items-center justify-center p-4 z-[9999] animate-modal-overlay">
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden flex flex-col animate-modal-card">
            <div className="p-4 border-b border-gray-100 flex items-center justify-between">
              <h2 className="text-lg font-bold text-gray-900">Upload File</h2>
              <button
                type="button"
                disabled={isUploadingFile}
                onClick={() => { if (!isUploadingFile) { setIsFileModalOpen(false); setSelectedFile(null); } }}
                className="text-gray-400 hover:text-gray-600 disabled:opacity-40 cursor-pointer"
              >×</button>
            </div>
            <form onSubmit={handleUploadFile} className="p-4 flex flex-col gap-4">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Name</label>
                <input required type="text" name="name" maxLength={200} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <input type="hidden" name="category" value={fileUploadCategory} />
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">File</label>
                <DragDropFileUpload
                  accept={
                    fileUploadCategory === 'Manual'
                      ? '.doc,.docx,.pdf,.ppt,.pptx,.pub,.xls,.xlsx'
                      : ['OrgStructure', 'Excellence'].includes(fileUploadCategory)
                        ? 'image/*'
                        : '*/*'
                  }
                  multiple={false}
                  maxSizeMB={fileUploadCategory === 'Manual' ? 20 : 10}
                  onFilesSelected={(filesList) => setSelectedFile(filesList[0])}
                  label="Click to upload file or drag and drop"
                  subLabel={`Maximum file size: ${fileUploadCategory === 'Manual' ? '20MB' : '10MB'}`}
                />
                {selectedFile && (
                  <div className="mt-3 flex flex-col items-center">
                    {selectedFilePreviewUrl ? (
                      <img src={selectedFilePreviewUrl} alt="Preview" className="h-32 w-auto object-contain rounded border border-gray-200 shadow-sm animate-modal-card" />
                    ) : (
                      <p className="text-sm font-medium text-green-600">Selected: {selectedFile.name}</p>
                    )}
                  </div>
                )}
              </div>
              <label className="flex items-center gap-2 cursor-pointer mt-2">
                <input type="checkbox" name="is_active" defaultChecked={true} className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-600" />
                <span className="text-sm font-medium text-gray-700">File is Active</span>
              </label>
              <div className="flex justify-end gap-2 mt-4 pt-4 border-t border-gray-100">
                <button
                  type="button"
                  disabled={isUploadingFile}
                  onClick={() => { if (!isUploadingFile) { setIsFileModalOpen(false); setSelectedFile(null); } }}
                  className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg disabled:opacity-50"
                >Cancel</button>
                <button type="submit" className="px-4 py-2 text-sm font-medium text-white bg-blue-900 rounded-lg flex items-center justify-center gap-2" disabled={!selectedFile || isUploadingFile}>
                  {isUploadingFile ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> : null}
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}

      <UndoDeleteToast
        undoState={undoState}
        onUndo={cancelDelete}
        onExecuteNow={executeNow}
      />
    </>
  );
}
