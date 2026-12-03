import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import {
  referenceApi,
  ResearchReference,
  PaginatedReferences,
  RESEARCH_DEPARTMENTS,
  ResearchDepartment,
} from '@/src/Endpoints/referenceApi';
import { bulkApi } from '@/src/Endpoints/bulkApi';
import { Search, Plus, Edit2, Trash2, X, Save, Upload, Link, Loader2, CheckCircle2 } from 'lucide-react';
import {
  useCachedQuery,
  revalidateCacheByPrefix,
  useChunkedSync,
  useDebounce,
  useDraggableScroll,
  useModalSafeCmsSync,
  usePersistentState,
  useScrollRestoration,
  useToast,
  useUndoDelete,
} from '@/src/Hooks';
import { UndoDeleteToast } from '@/src/Components/Shared/UndoDeleteToast';
import { Pagination } from '@/src/Components/Shared/Pagination';
import { PAGE_SIZE_OPTIONS } from '@/src/Hooks/usePagination';
import { ExcelUploadModal } from '@/src/Features/Admin/components/ExcelUploadModal';
import { DragDropFileUpload } from '@/src/Components/Shared/DragDropFileUpload';
import { ScrollableSelect, type ScrollableSelectOption } from '@/src/Components/Shared/ScrollableSelect';
import { enqueueUploadJob } from '@/src/Libs/uploadJobManager';

const DEPT_SHORT: Record<string, string> = {
  'Research of Bachelor of Science in Forestry (BSF)': 'BSF',
  'Research Books for Bachelor of Science in Computer Science': 'BSCS',
  'Research Books for Agri. Business Management': 'ABM',
  'Narrative Report of Secondary Education': 'Secondary Ed.',
};

export function ResearchReferencesManager({ active = true }: { active?: boolean }) {
  const [page, setPage] = usePersistentState<number>('admin:references:page', 1, { storage: 'session' });
  const [limit, setLimit] = usePersistentState<number>('admin:references:limit', 20, { storage: 'session' });
  const [search, setSearch] = usePersistentState<string>('admin:references:search', '', { storage: 'session' });
  const debouncedSearch = useDebounce(search, 500);
  const [filterCategory, setFilterCategory] = usePersistentState<string>('admin:references:category', 'All', { storage: 'session' });
  const [filterDepartment, setFilterDepartment] = usePersistentState<string>('admin:references:department', 'All', { storage: 'session' });

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [editingRef, setEditingRef] = useState<ResearchReference | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Controlled category & department inside the Add/Edit form (to drive department enable/disable)
  const [formCategory, setFormCategory] = useState<string>('Research for College Student in JRMSU');
  const [formDepartment, setFormDepartment] = useState<string>('');

  // Access type fields
  const [accessType, setAccessType] = useState<'none' | 'link' | 'file'>('none');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [isDeletingBulk, setIsDeletingBulk] = useState(false);

  const { showToast, upsertToast, updateToast, removeToast } = useToast();
  const { undoState, triggerDelete, cancelDelete, executeNow } = useUndoDelete();
  const scrollRef = useDraggableScroll<HTMLDivElement>();

  const cacheKey = `admin:references:p${page}:l${limit}:s${debouncedSearch}:c${filterCategory}:d${filterDepartment}`;
  const {
    data,
    isLoading: loading,
    error,
    refetch,
    mutate,
  } = useCachedQuery<PaginatedReferences>({
    key: cacheKey,
    fetcher: () => referenceApi.getAllReferences(page, limit, debouncedSearch, filterCategory, filterDepartment),
    staleTimeMs: 30_000,
    persistStorage: true,
    enabled: active,
    listenCmsUpdate: false,
  });

  const { captureNow, highlightedId, setLastAnchorId, restoreNow } = useScrollRestoration({
    storageKey: 'admin:references',
    isReady: active && !loading,
    horizontalRef: scrollRef,
  });

  const dataRef = useRef<PaginatedReferences | null>(data ?? null);
  dataRef.current = data ?? null;

  useEffect(() => {
    if (data && data.total_pages > 0 && page > data.total_pages) {
      setPage(data.total_pages);
    }
  }, [data, page, setPage]);

  useEffect(() => {
    if (error) {
      showToast(error.message || 'Failed to load references', 'error');
    }
  }, [error, showToast]);

  useEffect(() => {
    setSelectedIds(new Set());
  }, [page, limit, debouncedSearch, filterCategory, filterDepartment]);

  const { state: syncState, startSync, cancelSync, resetSync } = useChunkedSync(() => {
    markLocalSave();
    revalidateCacheByPrefix('admin:references');
    refetch();
    setTimeout(() => {
      resetSync();
      setIsUploadModalOpen(false);
    }, 3000);
  });

  const { markLocalSave } = useModalSafeCmsSync({
    enabled: active,
    isBusy:
      isModalOpen ||
      isUploadModalOpen ||
      isSaving ||
      isDeletingBulk ||
      syncState.isActive ||
      Boolean(undoState?.isOpen),
    captureNow,
    restoreNow,
    onSync: () => refetch(),
  });

  const handleSearch = (e: React.ChangeEvent<HTMLInputElement>) => {
    setSearch(e.target.value);
    setPage(1);
  };

  const handleFilterCategoryChange = (nextCategory: string) => {
    setFilterCategory(nextCategory);
    setFilterDepartment('All');
    setPage(1);
  };

  const handleFilterDepartmentChange = (nextDepartment: string) => {
    setFilterDepartment(nextDepartment);
    setPage(1);
  };

  const handlePageSizeChange = (newLimit: number) => {
    setLimit(newLimit);
    setPage(1);
  };

  const handleSave = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSaving) return;
    const targetEditing = editingRef;
    captureNow(targetEditing?.id ?? null);
    setIsSaving(true);
    const toastId = `ref-save-${targetEditing?.id ?? 'new'}-${Date.now()}`;
    const refTitle = String(new FormData(e.currentTarget).get('title') ?? 'Reference').trim() || 'Reference';
    upsertToast(toastId, `Saving reference "${refTitle}"...`, 'loading');

    const fd = new FormData(e.currentTarget);
    const catValue = formCategory;
    const deptValue = formDepartment;

    const payload: Partial<ResearchReference> = {
      category: catValue as ResearchReference['category'],
      department:
        catValue === 'Research for College Student in JRMSU' && deptValue
          ? (deptValue as ResearchDepartment)
          : null,
      no: fd.get('no') ? parseInt(fd.get('no') as string, 10) : null,
      acc_no: (fd.get('acc_no') as string) || null,
      call_number: (fd.get('call_number') as string) || null,
      title: fd.get('title') as string,
      author: (fd.get('author') as string) || null,
      copyright: (fd.get('copyright') as string) || null,
      remarks: (fd.get('remarks') as string) || null,
      resource_status: (fd.get('resource_status') as string) || null,
      inventory_year: (fd.get('inventory_year') as string) || null,
      access_type: accessType,
      access_link: accessType === 'link' ? (fd.get('access_link') as string) : null,
    };

    try {
      let savedRef: ResearchReference;

      if (targetEditing) {
        if (targetEditing.access_type === 'file' && accessType !== 'file') {
          await referenceApi.removeReferenceFile(targetEditing.id);
        }
        savedRef = await referenceApi.updateReference(targetEditing.id, payload);
      } else {
        savedRef = await referenceApi.createReference(payload);
      }

      if (accessType === 'file' && selectedFile) {
        const fileData = new FormData();
        fileData.append('access_file', selectedFile);
        removeToast(toastId);
        await enqueueUploadJob({
          module: 'references',
          endpoint: `/research-references/${savedRef.id}/upload_file/`,
          method: 'POST',
          formData: fileData,
          label: `document "${refTitle}"`,
          revalidatePrefixes: ['admin:references', 'admin:dashboard'],
          onSuccess: async () => {
            markLocalSave();
            await refetch();
          },
          onError: () => {
            void refetch();
          },
        });
      } else {
        updateToast(toastId, {
          message: `Reference ${targetEditing ? 'updated' : 'created'} successfully`,
          type: 'success',
        });
      }

      setIsModalOpen(false);
      setSelectedFile(null);
      markLocalSave();
      revalidateCacheByPrefix('admin:references');
      const refreshed = await refetch();
      if (savedRef?.id != null) {
        const results = refreshed?.results ?? dataRef.current?.results ?? [];
        const isOnCurrentPage = results.some((r) => r.id === savedRef.id);
        setLastAnchorId(savedRef.id);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(isOnCurrentPage ? savedRef.id : null);
          });
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to save reference';
      updateToast(toastId, { message, type: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleDelete = (ref: ResearchReference) => {
    captureNow(null);
    if (dataRef.current) {
      mutate({
        ...dataRef.current,
        results: dataRef.current.results.filter((r) => r.id !== ref.id),
      });
    }

    triggerDelete(
      ref.title,
      async () => {
        try {
          await referenceApi.deleteReference(ref.id);
          markLocalSave();
          revalidateCacheByPrefix('admin:references');
          await refetch();
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(null);
            });
          });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : 'Failed to delete reference';
          showToast(message, 'error');
          await refetch();
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(ref.id);
            });
          });
        }
      },
      () => {
        showToast('Deletion undone', 'success');
        refetch().then(() => {
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(ref.id);
            });
          });
        });
      },
    );
  };

  const currentPageIds = useMemo(() => data?.results.map((r) => r.id) ?? [], [data]);
  const allPageSelected =
    currentPageIds.length > 0 && currentPageIds.every((id) => selectedIds.has(id));

  const handleSelectAll = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.checked && currentPageIds.length > 0) {
      setSelectedIds(new Set(currentPageIds));
    } else {
      setSelectedIds(new Set());
    }
  };

  const handleSelectOne = (id: number) => {
    const newSet = new Set(selectedIds);
    if (newSet.has(id)) newSet.delete(id);
    else newSet.add(id);
    setSelectedIds(newSet);
  };

  const handleBulkDelete = () => {
    if (selectedIds.size === 0) return;
    const idsToDelete = Array.from<number>(selectedIds);
    const deleteIdSet = new Set(idsToDelete);
    const count = idsToDelete.length;

    captureNow(null);
    if (dataRef.current) {
      mutate({
        ...dataRef.current,
        results: dataRef.current.results.filter((r) => !deleteIdSet.has(r.id)),
      });
    }

    triggerDelete(
      `${count} references`,
      async () => {
        setIsDeletingBulk(true);
        const toastId = showToast(`Moving ${count} reference(s) to Recycle Bin...`, 'loading');
        try {
          const res = await bulkApi.delete('RESEARCH_REF', idsToDelete);
          setSelectedIds(new Set());
          markLocalSave();
          revalidateCacheByPrefix('admin:references');
          revalidateCacheByPrefix('admin:recycle-bin');
          const deletedCount = res?.deleted_count ?? count;
          const errorCount = res?.error_count ?? 0;
          await refetch();
          if (errorCount > 0) {
            showToast(
              `Moved ${deletedCount} reference(s) to Recycle Bin; ${errorCount} failed`,
              deletedCount > 0 ? 'warning' : 'error',
            );
          } else {
            showToast(`Moved ${deletedCount} reference(s) to Recycle Bin`, 'success');
          }
        } catch {
          await refetch();
          showToast('Failed to move selected references to Recycle Bin', 'error');
        } finally {
          setIsDeletingBulk(false);
          removeToast(toastId);
        }
      },
      () => {
        showToast('Bulk deletion undone', 'success');
        refetch();
      },
    );
  };

  const openModal = (ref: ResearchReference | null = null) => {
    setEditingRef(ref);
    setFormCategory(ref?.category || 'Research for College Student in JRMSU');
    setFormDepartment(ref?.department || '');
    setAccessType(ref?.access_type || 'none');
    setSelectedFile(null);
    setIsModalOpen(true);
  };

  const isStudentResearch = formCategory === 'Research for College Student in JRMSU';

  const filterCategoryOptions = useMemo<ScrollableSelectOption[]>(
    () => [
      { value: 'All', label: 'All Categories' },
      { value: 'Research for College Student in JRMSU', label: 'Student Research' },
      { value: 'Thesis and Dissertation', label: 'Thesis & Dissertation' },
    ],
    [],
  );

  const filterDepartmentOptions = useMemo<ScrollableSelectOption[]>(
    () => [
      { value: 'All', label: 'All Departments' },
      ...RESEARCH_DEPARTMENTS.map((d) => ({
        value: d,
        label: DEPT_SHORT[d] ?? d,
      })),
    ],
    [],
  );

  const modalCategoryOptions = useMemo<ScrollableSelectOption[]>(
    () => [
      { value: 'Research for College Student in JRMSU', label: 'Research for College Student in JRMSU' },
      { value: 'Thesis and Dissertation', label: 'Thesis and Dissertation' },
    ],
    [],
  );

  const modalDepartmentOptions = useMemo<ScrollableSelectOption[]>(
    () => [
      { value: '', label: 'Select department...', disabled: true },
      ...RESEARCH_DEPARTMENTS.map((d) => ({
        value: d,
        label: d,
      })),
    ],
    [],
  );

  return (
    <div>
      {/* Toolbar */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4 mb-6">
        {/* Filters */}
        <div className="flex flex-wrap gap-3 w-full lg:w-auto">
          <div className="relative">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" size={16} />
            <input
              type="text"
              placeholder="Search title, author..."
              value={search}
              onChange={handleSearch}
              className="pl-9 pr-4 py-2 border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 w-full sm:w-56 text-sm"
            />
          </div>

          <ScrollableSelect
            value={filterCategory}
            options={filterCategoryOptions}
            onChange={handleFilterCategoryChange}
            ariaLabel="Filter by category"
            menuMaxHeightClass="max-h-56"
            className="w-full sm:w-auto min-w-[160px]"
          />

          {/* Department filter — only meaningful when category is Student Research */}
          <ScrollableSelect
            value={filterDepartment}
            options={filterDepartmentOptions}
            onChange={handleFilterDepartmentChange}
            disabled={filterCategory === 'Thesis and Dissertation'}
            ariaLabel="Filter by department"
            menuMaxHeightClass="max-h-56"
            className={`w-full sm:w-auto min-w-[160px] transition-opacity ${
              filterCategory === 'Thesis and Dissertation' ? 'opacity-40' : ''
            }`}
          />
        </div>

        {/* Action buttons */}
        <div className="flex items-center gap-3 shrink-0">
          <div className="flex gap-2 items-center">
            <button
              className="admin-btn admin-btn--secondary text-sm"
              onClick={() => {
                if (allPageSelected || (selectedIds.size > 0 && currentPageIds.length === 0)) {
                  setSelectedIds(new Set());
                } else {
                  setSelectedIds(new Set(currentPageIds));
                }
              }}
              disabled={isDeletingBulk || (currentPageIds.length === 0 && selectedIds.size === 0)}
            >
              {allPageSelected || (selectedIds.size > 0 && currentPageIds.length === 0)
                ? 'Unselect All'
                : `Select All (${currentPageIds.length})`}
            </button>
            {selectedIds.size > 0 && (
              <button
                onClick={handleBulkDelete}
                disabled={isDeletingBulk}
                className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-red-600 border border-red-600 rounded-lg hover:bg-red-700 transition-colors disabled:opacity-50 cursor-pointer disabled:bg-gray-400 disabled:border-gray-400"
              >
                {isDeletingBulk ? <><Loader2 size={16} className="animate-spin" /> Removing...</> : <><Trash2 size={16} /> Remove Selected ({selectedIds.size})</>}
              </button>
            )}
            <button
              disabled={syncState.isActive}
              onClick={() => setIsUploadModalOpen(true)}
              className={`flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg transition-colors cursor-pointer ${syncState.isActive ? 'text-gray-400 bg-gray-50 border border-gray-200 cursor-not-allowed' : 'text-emerald-700 bg-emerald-50 border border-emerald-200 hover:bg-emerald-100'}`}
            >
              <Upload size={16} />
              {syncState.isActive ? 'Sync in Progress...' : 'Upload Excel / CSV'}
            </button>
            {syncState.isActive && !isUploadModalOpen && (
              <button
                onClick={() => setIsUploadModalOpen(true)}
                className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-blue-700 bg-blue-50 border border-blue-200 rounded-lg hover:bg-blue-100 transition-colors cursor-pointer"
              >
                View Sync Progress
              </button>
            )}
            <button
              onClick={() => openModal()}
              className="admin-btn admin-btn--primary flex items-center gap-2"
            >
              <Plus size={16} /> Add Reference
            </button>
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="admin-table-scroll" ref={scrollRef}>
        <table className="admin-table min-w-[1300px]">
          <thead>
            <tr>
              <th className="w-10 text-center">
                <input
                  type="checkbox"
                  className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-50"
                  checked={allPageSelected}
                  disabled={isDeletingBulk || currentPageIds.length === 0}
                  onChange={handleSelectAll}
                />
              </th>
              <th className="w-12">No.</th>
              <th className="w-24">Acc No.</th>
              <th className="w-24">Call No.</th>
              <th className="w-64">Title</th>
              <th className="w-40">Author</th>
              <th className="w-28">Category</th>
              <th className="w-24">Dept.</th>
              <th className="w-20">Copyright</th>
              <th className="w-28">Status</th>
              <th className="w-32">Access</th>
              <th className="w-20">Actions</th>
            </tr>
          </thead>
          <tbody>
            {loading && !data ? (
              <tr><td colSpan={12} className="text-center py-8 text-gray-500">Loading references...</td></tr>
            ) : data?.results.length === 0 ? (
              <tr><td colSpan={12} className="text-center py-8 text-gray-500">No references found.</td></tr>
            ) : (
              data?.results.map((ref) => (
                <tr
                  key={ref.id}
                  data-cache-anchor-id={String(ref.id)}
                  className={`hover:bg-gray-50 ${highlightedId === String(ref.id) ? 'ring-2 ring-amber-400 bg-amber-50/40' : ''}`}
                >
                  <td className="text-center">
                    <input
                      type="checkbox"
                      className="rounded border-gray-300 text-blue-600 focus:ring-blue-500 cursor-pointer disabled:opacity-50"
                      checked={selectedIds.has(ref.id)}
                      disabled={isDeletingBulk}
                      onChange={() => handleSelectOne(ref.id)}
                    />
                  </td>
                  <td>{ref.no || '-'}</td>
                  <td>{ref.acc_no || '-'}</td>
                  <td>{ref.call_number || '-'}</td>
                  <td className="font-medium text-gray-900">{ref.title}</td>
                  <td>{ref.author || '-'}</td>
                  <td>
                    <span className={`text-[10px] px-2 py-1 rounded-full font-medium ${
                      ref.category === 'Thesis and Dissertation'
                        ? 'bg-purple-50 text-purple-700 border border-purple-200'
                        : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                    }`}>
                      {ref.category === 'Thesis and Dissertation' ? 'Thesis' : 'Research'}
                    </span>
                  </td>
                  <td>
                    {ref.department ? (
                      <span className="text-[10px] px-2 py-1 rounded-full font-medium bg-blue-50 text-blue-700 border border-blue-200 whitespace-nowrap">
                        {DEPT_SHORT[ref.department] ?? ref.department}
                      </span>
                    ) : (
                      <span className="text-gray-400">-</span>
                    )}
                  </td>
                  <td>{ref.copyright || '-'}</td>
                  <td>
                    <span className="bg-gray-100 text-gray-700 text-xs px-2 py-1 rounded">
                      {ref.resource_status || 'Available'}
                    </span>
                  </td>
                  <td>
                    {ref.access_type === 'none' && (
                      <span className="text-[10px] px-2 py-1 rounded bg-gray-100 text-gray-500 font-medium whitespace-nowrap">Not Available</span>
                    )}
                    {ref.access_type === 'link' && (
                      <a href={ref.access_link || '#'} target="_blank" rel="noreferrer" className="text-[10px] px-2 py-1 rounded bg-emerald-50 text-emerald-700 font-medium border border-emerald-200 flex items-center gap-1 w-max">
                        <Link size={10} /> Link Available
                      </a>
                    )}
                    {ref.access_type === 'file' && (
                      <span className="text-[10px] px-2 py-1 rounded bg-blue-50 text-blue-700 font-medium border border-blue-200 whitespace-nowrap">
                        File Attached
                      </span>
                    )}
                  </td>
                  <td>
                    <div className="flex gap-2">
                      <button onClick={() => openModal(ref)} className="p-1.5 bg-blue-50 text-blue-600 rounded hover:bg-blue-100 transition-colors cursor-pointer" title="Edit">
                        <Edit2 size={16} />
                      </button>
                      <button onClick={() => handleDelete(ref)} className="p-1.5 bg-red-50 text-red-600 rounded hover:bg-red-100 transition-colors cursor-pointer" title="Delete">
                        <Trash2 size={16} />
                      </button>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {data && data.count > 0 && (
        <div className="mt-6">
          <Pagination
            currentPage={data.current_page}
            totalPages={data.total_pages}
            totalItems={data.count}
            itemsPerPage={limit}
            onPageChange={setPage}
            onPageSizeChange={handlePageSizeChange}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
          />
        </div>
      )}

      {/* Add/Edit Modal */}
      {isModalOpen && createPortal(
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center p-4 animate-modal-overlay z-[9999]" onClick={() => setIsModalOpen(false)}>
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-2xl max-h-[90vh] flex flex-col overflow-hidden animate-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="sticky top-0 bg-white border-b border-gray-100 z-10 p-6 flex justify-between items-center shrink-0">
              <h2 className="text-xl font-bold text-gray-900">{editingRef ? 'Edit Reference' : 'Add New Reference'}</h2>
              <button type="button" onClick={() => setIsModalOpen(false)} className="text-gray-400 hover:text-gray-600 p-2 rounded-full hover:bg-gray-100 transition-colors cursor-pointer">
                <X size={20} />
              </button>
            </div>

            <form onSubmit={handleSave} className="p-6 overflow-y-auto">
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                {/* Category */}
                <div className="col-span-1 md:col-span-2">
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Category *</label>
                  <ScrollableSelect
                    value={formCategory}
                    options={modalCategoryOptions}
                    onChange={(nextCategory) => {
                      setFormCategory(nextCategory);
                      if (nextCategory !== 'Research for College Student in JRMSU') {
                        setFormDepartment('');
                      }
                    }}
                    required
                    ariaLabel="Category"
                    menuMaxHeightClass="max-h-48"
                    className="w-full"
                  />
                </div>

                {/* Department — enabled only for student research */}
                <div className="col-span-1 md:col-span-2">
                  <label className={`block text-sm font-semibold mb-2 transition-colors ${isStudentResearch ? 'text-gray-700' : 'text-gray-300'}`}>
                    Department {isStudentResearch ? '*' : '(not applicable for Thesis)'}
                  </label>
                  <ScrollableSelect
                    value={formDepartment}
                    options={modalDepartmentOptions}
                    onChange={setFormDepartment}
                    placeholder="Select department..."
                    disabled={!isStudentResearch}
                    required={isStudentResearch}
                    ariaLabel="Department"
                    menuMaxHeightClass="max-h-48"
                    className={`w-full transition-all ${!isStudentResearch ? 'opacity-50' : ''}`}
                  />
                  {!isStudentResearch && (
                    <p className="text-xs text-gray-400 mt-1">Department is only available for student research records.</p>
                  )}
                </div>

                {/* Title */}
                <div className="col-span-1 md:col-span-2">
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Title *</label>
                  <input type="text" name="title" defaultValue={editingRef?.title} required className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="Enter title" />
                </div>

                {/* Author */}
                <div className="col-span-1 md:col-span-2">
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Author</label>
                  <input type="text" name="author" defaultValue={editingRef?.author || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="Enter author(s)" />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Accession No.</label>
                  <input type="text" name="acc_no" defaultValue={editingRef?.acc_no || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="e.g. 12345" />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Call Number</label>
                  <input type="text" name="call_number" defaultValue={editingRef?.call_number || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="e.g. QA 76.73" />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">No.</label>
                  <input type="number" name="no" defaultValue={editingRef?.no || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="Numeric identifier" />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Copyright Year</label>
                  <input type="text" name="copyright" defaultValue={editingRef?.copyright || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="e.g. 2023" />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Resource Status</label>
                  <input type="text" name="resource_status" defaultValue={editingRef?.resource_status || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="e.g. Available, Lost, Damaged" />
                </div>

                <div>
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Inventory Year</label>
                  <input type="text" name="inventory_year" defaultValue={editingRef?.inventory_year || ''} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="e.g. 2026" />
                </div>

                <div className="col-span-1 md:col-span-2 pt-4 border-t border-gray-100 mt-2">
                  <label className="block text-sm font-semibold text-gray-700 mb-3">Soft Copy / Link Access</label>
                  <div className="flex flex-wrap gap-4 mb-4">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="access_type_radio" checked={accessType === 'none'} onChange={() => setAccessType('none')} className="text-blue-600 focus:ring-blue-500" />
                      <span className="text-sm font-medium text-gray-700">No Access</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="access_type_radio" checked={accessType === 'link'} onChange={() => setAccessType('link')} className="text-blue-600 focus:ring-blue-500" />
                      <span className="text-sm font-medium text-gray-700">Online Link</span>
                    </label>
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="radio" name="access_type_radio" checked={accessType === 'file'} onChange={() => setAccessType('file')} className="text-blue-600 focus:ring-blue-500" />
                      <span className="text-sm font-medium text-gray-700">Upload File</span>
                    </label>
                  </div>

                  {accessType === 'link' && (
                    <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                      <input type="url" name="access_link" defaultValue={editingRef?.access_link || ''} required className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none text-sm" placeholder="https://example.com/document" />
                    </div>
                  )}

                  {accessType === 'file' && (
                    <div className="animate-in fade-in slide-in-from-top-2 duration-200">
                      <DragDropFileUpload
                        onFilesSelected={(files) => setSelectedFile(files[0] || null)}
                        multiple={false}
                        accept=".pdf,.docx,.pptx,.pub,.xlsx"
                        maxSizeMB={25}
                        label="Click to upload document or drag and drop"
                        subLabel="Accepts PDF, DOCX, PPTX, PUB, XLSX up to 25MB"
                      />
                      {selectedFile && (
                        <div className="mt-2 flex items-center justify-between gap-2 px-3 py-2 bg-blue-50 border border-blue-200 rounded-lg text-xs text-blue-700">
                          <span className="flex items-center gap-1.5 font-medium truncate">
                            <CheckCircle2 size={14} className="shrink-0 text-blue-600" />
                            <span className="truncate">{selectedFile.name}</span>
                          </span>
                          <button
                            type="button"
                            onClick={() => setSelectedFile(null)}
                            className="inline-flex items-center gap-1 text-blue-700 hover:text-red-600 font-semibold shrink-0 cursor-pointer transition-colors"
                            aria-label="Clear selected file"
                          >
                            <X size={14} />
                            Clear
                          </button>
                        </div>
                      )}
                      {editingRef?.access_file && !selectedFile && (
                        <p className="text-xs text-blue-600 mt-2 font-medium">Currently attached: {editingRef.access_file.split('/').pop()}</p>
                      )}
                    </div>
                  )}
                </div>

                <div className="col-span-1 md:col-span-2">
                  <label className="block text-sm font-semibold text-gray-700 mb-2">Remarks</label>
                  <textarea name="remarks" defaultValue={editingRef?.remarks || ''} rows={3} className="w-full px-4 py-2.5 border border-gray-300 rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500 outline-none resize-none text-sm" placeholder="Any additional notes..." />
                </div>
              </div>

              <div className="mt-6 flex justify-end gap-3 pt-4 border-t border-gray-100">
                <button type="button" onClick={() => setIsModalOpen(false)} className="px-6 py-2.5 text-gray-700 font-medium bg-gray-100 rounded-lg hover:bg-gray-200 transition-colors text-sm cursor-pointer">
                  Cancel
                </button>
                <button type="submit" disabled={isSaving} className="px-6 py-2.5 text-white font-medium bg-blue-600 rounded-lg hover:bg-blue-700 transition-colors disabled:opacity-50 flex items-center gap-2 text-sm cursor-pointer">
                  <Save size={18} /> {isSaving ? 'Saving...' : 'Save Reference'}
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}

      {/* Excel/CSV Upload Modal */}
      {isUploadModalOpen && (
        <ExcelUploadModal
          onClose={() => {
            setIsUploadModalOpen(false);
            if (!syncState.isActive && syncState.finalResult) {
              resetSync();
            }
          }}
          syncState={syncState}
          startSync={startSync}
          cancelSync={cancelSync}
        />
      )}

      {/* Sync Toast Notification */}
      {syncState.message && (
        <div className="fixed bottom-6 right-6 z-[99999] animate-in slide-in-from-bottom-5 fade-in duration-300" style={{ zIndex: 999999 }}>
          <div className={`shadow-lg rounded-xl border p-4 flex items-center gap-3 ${syncState.isCancelled ? 'bg-red-50 border-red-200' : syncState.isActive ? 'bg-blue-50 border-blue-200' : 'bg-emerald-50 border-emerald-200'}`}>
            {syncState.isActive ? (
              <Loader2 className="animate-spin text-blue-600" size={24} />
            ) : syncState.isCancelled ? (
              <X className="text-red-600" size={24} />
            ) : (
              <CheckCircle2 className="text-emerald-600" size={24} />
            )}
            <div>
              <p className={`font-semibold text-sm ${syncState.isCancelled ? 'text-red-800' : syncState.isActive ? 'text-blue-800' : 'text-emerald-800'}`}>
                {syncState.message}
              </p>
              {syncState.totalRecords > 0 && syncState.isActive && (
                <p className="text-xs text-blue-600/80 mt-0.5">
                  Processing chunked records in background...
                </p>
              )}
            </div>
          </div>
        </div>
      )}

      <UndoDeleteToast
        undoState={undoState}
        onUndo={cancelDelete}
        onExecuteNow={executeNow}
      />
    </div>
  );
}
