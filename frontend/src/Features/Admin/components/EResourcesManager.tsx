import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { eresourceApi, EResourceDepartment, EResourceFile } from '@/src/Endpoints/eresourceApi';
import { Plus, Trash2, Edit2, FolderOpen, FileText, ChevronRight, ChevronDown } from 'lucide-react';
import {
  useCachedQuery,
  revalidateCacheByPrefix,
  useModalSafeCmsSync,
  usePersistentState,
  useScrollRestoration,
  useToast,
  useUndoDelete,
} from '@/src/Hooks';
import { bulkApi } from '@/src/Endpoints/bulkApi';
import { UndoDeleteToast } from '@/src/Components/Shared/UndoDeleteToast';
import { DragDropFileUpload } from '@/src/Components/Shared/DragDropFileUpload';
import { ScrollableSelect, type ScrollableSelectOption } from '@/src/Components/Shared/ScrollableSelect';
import { enqueueUploadJob, useUploadJobs } from '@/src/Libs/uploadJobManager';

export function EResourcesManager() {
  const [expandedFolderIds, setExpandedFolderIds] = usePersistentState<string[]>('admin:eresources:expanded', [], { storage: 'session' });
  const expandedFolders = useMemo(() => new Set<string>(expandedFolderIds), [expandedFolderIds]);
  const [selectedDeptId, setSelectedDeptId] = usePersistentState<number | null>('admin:eresources:selectedDeptId', null, { storage: 'session' });

  const [selectedDeptIds, setSelectedDeptIds] = useState<Set<number>>(new Set());
  const [selectedFileIds, setSelectedFileIds] = useState<Set<number>>(new Set());

  // Modals
  const [isDeptModalOpen, setIsDeptModalOpen] = useState(false);
  const [editingDept, setEditingDept] = useState<EResourceDepartment | null>(null);
  const [deptParentId, setDeptParentId] = useState<string>('');

  const [isFileModalOpen, setIsFileModalOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const [isSavingDept, setIsSavingDept] = useState(false);
  const [isUploadingFile, setIsUploadingFile] = useState(false);

  const { undoState, triggerDelete, cancelDelete, executeNow } = useUndoDelete();
  const { showToast, upsertToast, updateToast, removeToast } = useToast();
  const [isRemoving, setIsRemoving] = useState(false);
  const activeEresourceJobs = useUploadJobs('eresources').filter(
    (j) => j.status === 'queued' || j.status === 'uploading' || j.status === 'retrying',
  );

  const {
    data: cachedDepartments,
    isLoading,
    error,
    refetch: loadData,
    mutate: mutateDepartments,
  } = useCachedQuery<EResourceDepartment[]>({
    key: 'admin:eresources',
    fetcher: () => eresourceApi.getAllDepartments(),
    staleTimeMs: 30_000,
    persistStorage: true,
    listenCmsUpdate: false,
  });

  const { captureNow, highlightedId, setLastAnchorId, restoreNow } = useScrollRestoration({
    storageKey: 'admin:eresources',
    isReady: !isLoading,
  });

  const { markLocalSave } = useModalSafeCmsSync({
    isBusy:
      isDeptModalOpen ||
      isFileModalOpen ||
      isSavingDept ||
      isUploadingFile ||
      isRemoving ||
      Boolean(undoState?.isOpen),
    captureNow,
    restoreNow,
    onSync: () => loadData(),
  });

  const departments = cachedDepartments ?? [];
  const departmentsRef = useRef<EResourceDepartment[]>(departments);
  departmentsRef.current = departments;

  useEffect(() => {
    if (error) {
      showToast(error.message || 'Failed to load departments', 'error');
    }
  }, [error, showToast]);

  const toggleFolder = (id: number) => {
    const key = String(id);
    setExpandedFolderIds((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key],
    );
  };

  const handleSaveDept = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (isSavingDept) return;
    captureNow(editingDept ? `dept:${editingDept.id}` : null);
    setIsSavingDept(true);

    const fd = new FormData(e.currentTarget);
    const payload = {
      name: fd.get('name') as string,
      parent: deptParentId ? parseInt(deptParentId, 10) : null,
    };
    const toastId = `eresource-dept-${editingDept?.id ?? 'new'}-${Date.now()}`;
    upsertToast(toastId, `Saving folder "${payload.name}"...`, 'loading');

    try {
      const savedDept = editingDept
        ? await eresourceApi.updateDepartment(editingDept.id, payload)
        : await eresourceApi.createDepartment(payload);
      if (payload.parent !== null) {
        const parentKey = String(payload.parent);
        setExpandedFolderIds((prev) => (prev.includes(parentKey) ? prev : [...prev, parentKey]));
      }
      markLocalSave();
      revalidateCacheByPrefix('admin:eresources');
      updateToast(toastId, {
        message: `Department ${editingDept ? 'updated' : 'created'} successfully`,
        type: 'success',
      });
      setIsDeptModalOpen(false);
      await loadData();
      if (savedDept?.id != null) {
        const anchorId = `dept:${savedDept.id}`;
        setLastAnchorId(anchorId);
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(anchorId);
          });
        });
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to save department';
      updateToast(toastId, { message, type: 'error' });
    } finally {
      setIsSavingDept(false);
    }
  };

  const findDeptById = (depts: EResourceDepartment[], id: number): EResourceDepartment | null => {
    for (const d of depts) {
      if (d.id === id) return d;
      if (d.children) {
        const found = findDeptById(d.children, id);
        if (found) return found;
      }
    }
    return null;
  };

  const handleDeleteDept = (id: number) => {
    let deptToDelete: EResourceDepartment | null = null;
    const findDept = (depts: EResourceDepartment[]) => {
      for (const d of depts) {
        if (d.id === id) {
          deptToDelete = d;
          return;
        }
        if (d.children) findDept(d.children);
      }
    };
    findDept(departmentsRef.current);

    if (!deptToDelete) return;

    captureNow(null);
    triggerDelete(
      (deptToDelete as EResourceDepartment).name,
      async () => {
        try {
          await eresourceApi.deleteDepartment(id);
          markLocalSave();
          revalidateCacheByPrefix('admin:eresources');
        } catch (err: unknown) {
          await loadData();
          const message = err instanceof Error ? err.message : 'Failed to delete department';
          showToast(message, 'error');
          requestAnimationFrame(() => {
            requestAnimationFrame(() => {
              restoreNow(`dept:${id}`);
            });
          });
        }
      },
      () => {
        loadData();
        showToast('Department restoration undone', 'success');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(`dept:${id}`);
          });
        });
      },
    );

    const isDescendant = (parentId: number, childId: number): boolean => {
      const parent = findDeptById(departmentsRef.current, parentId);
      if (!parent) return false;
      return !!findDeptById([parent], childId);
    };

    if (selectedDeptId && isDescendant(id, selectedDeptId)) {
      setSelectedDeptId(null);
    }

    const filterDept = (depts: EResourceDepartment[]): EResourceDepartment[] => {
      return depts
        .filter((d) => d.id !== id)
        .map((d) => ({
          ...d,
          children: d.children ? filterDept(d.children) : [],
        }));
    };
    mutateDepartments(filterDept(departmentsRef.current));
  };

  const handleBulkDeleteDepts = () => {
    if (selectedDeptIds.size === 0) return;
    const ids = Array.from<number>(selectedDeptIds);
    const idSet = new Set(ids);
    const count = ids.length;
    const backup = [...departmentsRef.current];

    captureNow(null);
    const filterDept = (depts: EResourceDepartment[]): EResourceDepartment[] => {
      return depts
        .filter((d) => !idSet.has(d.id))
        .map((d) => ({
          ...d,
          children: d.children ? filterDept(d.children) : [],
        }));
    };

    const nextDepts = filterDept(departmentsRef.current);
    if (selectedDeptId && !findDeptById(nextDepts, selectedDeptId)) {
      setSelectedDeptId(null);
      setSelectedFileIds(new Set());
    }
    mutateDepartments(nextDepts);
    setSelectedDeptIds(new Set());

    triggerDelete(
      `${count} selected folder(s)`,
      async () => {
        setIsRemoving(true);
        const toastId = showToast(`Removing ${count} folder(s)...`, 'loading');
        try {
          const res = await bulkApi.delete('ERESOURCE_DEPT', ids);
          markLocalSave();
          revalidateCacheByPrefix('admin:eresources');
          revalidateCacheByPrefix('admin:recycle-bin');
          const deletedCount = res?.deleted_count ?? count;
          const errorCount = res?.error_count ?? 0;
          await loadData();
          if (errorCount > 0) {
            showToast(
              `Removed ${deletedCount} folder(s) to Recycle Bin; ${errorCount} failed`,
              deletedCount > 0 ? 'warning' : 'error',
            );
          } else {
            showToast(`Removed ${deletedCount} folder(s) to Recycle Bin`, 'success');
          }
        } catch {
          await loadData();
          showToast('Failed to remove selected folders', 'error');
        } finally {
          setIsRemoving(false);
          removeToast(toastId);
        }
      },
      () => {
        mutateDepartments(backup);
        showToast('Bulk folder restoration undone', 'success');
      },
    );
  };

  const handleUploadFile = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!selectedDeptId) return;
    if (!selectedFile) {
      showToast('Please select a file to upload', 'error');
      return;
    }
    if (isUploadingFile) return;
    captureNow(null);
    setIsUploadingFile(true);

    const fd = new FormData(e.currentTarget);
    const displayName = String(fd.get('name') ?? selectedFile.name ?? 'E-Resource File').trim() || selectedFile.name;
    fd.append('department', selectedDeptId.toString());
    fd.append('file', selectedFile);

    await enqueueUploadJob({
      module: 'eresources',
      endpoint: '/eresource-files/',
      method: 'POST',
      formData: fd,
      label: `file "${displayName}"`,
      revalidatePrefixes: ['admin:eresources', 'admin:dashboard'],
      onSuccess: async (result) => {
        const savedFile = result as EResourceFile | null;
        markLocalSave();
        revalidateCacheByPrefix('admin:eresources');
        await loadData();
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
        void loadData();
      },
    });

    setIsUploadingFile(false);
    setIsFileModalOpen(false);
    setSelectedFile(null);
  };

  const handleDeleteFile = (id: number) => {
    let fileToDelete: EResourceFile | null = null;
    const findFile = (depts: EResourceDepartment[]) => {
      for (const d of depts) {
        if (d.files) {
          const f = d.files.find((file) => file.id === id);
          if (f) fileToDelete = f;
        }
        if (d.children) findFile(d.children);
      }
    };
    findFile(departmentsRef.current);
    if (!fileToDelete) return;

    captureNow(null);
    triggerDelete(
      (fileToDelete as EResourceFile).name,
      async () => {
        try {
          await eresourceApi.deleteFile(id);
          markLocalSave();
          revalidateCacheByPrefix('admin:eresources');
        } catch (err: unknown) {
          await loadData();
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
        loadData();
        showToast('File restoration undone', 'success');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow(`file:${id}`);
          });
        });
      },
    );

    const removeFileFromDept = (depts: EResourceDepartment[]): EResourceDepartment[] => {
      return depts.map((d) => ({
        ...d,
        files: d.files?.filter((f) => f.id !== id),
        children: d.children ? removeFileFromDept(d.children) : [],
      }));
    };
    mutateDepartments(removeFileFromDept(departmentsRef.current));
  };

  const handleBulkDeleteFiles = () => {
    if (selectedFileIds.size === 0) return;
    const ids = Array.from<number>(selectedFileIds);
    const idSet = new Set(ids);
    const count = ids.length;
    const backup = [...departmentsRef.current];

    captureNow(null);
    const removeFileFromDept = (depts: EResourceDepartment[]): EResourceDepartment[] => {
      return depts.map((d) => ({
        ...d,
        files: d.files?.filter((f) => !idSet.has(f.id)),
        children: d.children ? removeFileFromDept(d.children) : [],
      }));
    };

    mutateDepartments(removeFileFromDept(departmentsRef.current));
    setSelectedFileIds(new Set());

    triggerDelete(
      `${count} selected file(s)`,
      async () => {
        setIsRemoving(true);
        const toastId = showToast(`Removing ${count} file(s)...`, 'loading');
        try {
          const res = await bulkApi.delete('ERESOURCE_FILE', ids);
          markLocalSave();
          revalidateCacheByPrefix('admin:eresources');
          revalidateCacheByPrefix('admin:recycle-bin');
          const deletedCount = res?.deleted_count ?? count;
          const errorCount = res?.error_count ?? 0;
          await loadData();
          if (errorCount > 0) {
            showToast(
              `Removed ${deletedCount} file(s) to Recycle Bin; ${errorCount} failed`,
              deletedCount > 0 ? 'warning' : 'error',
            );
          } else {
            showToast(`Removed ${deletedCount} file(s) to Recycle Bin`, 'success');
          }
        } catch {
          await loadData();
          showToast('Failed to remove selected files', 'error');
        } finally {
          setIsRemoving(false);
          removeToast(toastId);
        }
      },
      () => {
        mutateDepartments(backup);
        showToast('Bulk file restoration undone', 'success');
      },
    );
  };

  const renderTree = (depts: EResourceDepartment[], level = 0) => {
    return depts.map((dept) => {
      const isExpanded = expandedFolders.has(String(dept.id));
      const isSelected = selectedDeptId === dept.id;
      const isHighlighted = highlightedId === `dept:${dept.id}`;
      const hasChildren = dept.children && dept.children.length > 0;

      return (
        <div key={dept.id} style={{ marginLeft: `${level * 16}px`, marginBottom: '2px' }}>
          <div
            data-cache-anchor-id={`dept:${dept.id}`}
            className={`flex items-center justify-between p-2 rounded-lg cursor-pointer group transition-colors ${
              isSelected ? 'bg-blue-50 border border-blue-200' : 'hover:bg-gray-50 border border-transparent'
            } ${isHighlighted ? 'ring-2 ring-amber-400 bg-amber-50/40' : ''}`}
            onClick={() => {
              if (dept.id !== selectedDeptId) {
                setSelectedFileIds(new Set());
              }
              setSelectedDeptId(dept.id);
              if (hasChildren && !expandedFolders.has(String(dept.id))) {
                toggleFolder(dept.id);
              }
            }}
          >
            <div className="flex items-center gap-1 flex-1 overflow-hidden min-w-0 pl-1">
              <input
                type="checkbox"
                className="mr-1 disabled:opacity-50"
                checked={selectedDeptIds.has(dept.id)}
                disabled={isRemoving}
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => {
                  const newSelected = new Set(selectedDeptIds);
                  if (e.target.checked) newSelected.add(dept.id);
                  else newSelected.delete(dept.id);
                  setSelectedDeptIds(newSelected);
                }}
              />
              <span
                className="w-5 h-5 flex items-center justify-center shrink-0 rounded hover:bg-gray-200 transition-colors"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFolder(dept.id);
                }}
              >
                {hasChildren ? (
                  isExpanded ? <ChevronDown size={14} className="text-gray-500" /> : <ChevronRight size={14} className="text-gray-500" />
                ) : null}
              </span>
              <FolderOpen size={16} className={`shrink-0 ${isSelected ? 'text-yellow-500' : 'text-yellow-400'}`} />
              <span className="font-medium text-gray-800 truncate text-sm" title={dept.name}>{dept.name}</span>
              {dept.files && dept.files.length > 0 && (
                <span className="ml-1 text-[10px] font-bold text-blue-500 bg-blue-50 px-1.5 py-0.5 rounded-full shrink-0">
                  {dept.files.length}
                </span>
              )}
            </div>
            <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  setEditingDept(dept);
                  setDeptParentId(dept.parent ? String(dept.parent) : '');
                  setIsDeptModalOpen(true);
                }}
                className="p-1 text-blue-600 hover:bg-blue-100 rounded cursor-pointer border-none bg-transparent"
                title="Edit folder"
              >
                <Edit2 size={12} />
              </button>
              <button
                onClick={(e) => {
                  e.stopPropagation();
                  handleDeleteDept(dept.id);
                }}
                className="p-1 text-red-600 hover:bg-red-100 rounded cursor-pointer border-none bg-transparent"
                title="Delete folder"
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>
          {isExpanded && dept.children && (
            <div className="border-l border-gray-200 ml-4 pl-1 mt-1">
              {renderTree(dept.children, level + 1)}
            </div>
          )}
        </div>
      );
    });
  };

  const selectedDept = selectedDeptId ? findDeptById(departments, selectedDeptId) : null;
  const allDeptIds = useMemo(() => {
    const ids: number[] = [];
    const extractIds = (depts: EResourceDepartment[]) => {
      depts.forEach((d) => {
        ids.push(d.id);
        if (d.children) extractIds(d.children);
      });
    };
    extractIds(departments);
    return ids;
  }, [departments]);
  const allDeptsSelected =
    allDeptIds.length > 0 && allDeptIds.every((id) => selectedDeptIds.has(id));
  const deptFileIds = selectedDept?.files?.map((f) => f.id) ?? [];
  const allDeptFilesSelected =
    deptFileIds.length > 0 && deptFileIds.every((id) => selectedFileIds.has(id));
  const loading = isLoading && departments.length === 0;
  const parentFolderOptions = useMemo<ScrollableSelectOption[]>(
    () => [
      { value: '', label: '-- None (Root Folder) --' },
      ...departments.map((d) => ({
        value: String(d.id),
        label: d.name,
      })),
    ],
    [departments],
  );

  return (
    <>
      <div className="admin-content__header">
        <h1>E-Resources Manager</h1>
        <p>Manage the E-Resources tree view and external databases.</p>
        {activeEresourceJobs.length > 0 && (
          <div className="mt-3 px-4 py-2 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 inline-flex items-center gap-2 text-xs font-medium">
            <span className="w-3.5 h-3.5 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
            Uploading {activeEresourceJobs.length} queued e-resource file{activeEresourceJobs.length > 1 ? 's' : ''} in background...
          </div>
        )}
      </div>

      <div className="flex flex-col lg:flex-row gap-6">
        {/* Tree Sidebar */}
        <div className="w-full lg:w-1/3 bg-white border border-gray-200 rounded-xl flex flex-col shadow-sm" style={{ minHeight: '600px' }}>
          <div className="p-4 border-b border-gray-100 flex items-center justify-between bg-gray-50 rounded-t-xl">
            <h2 className="font-semibold text-gray-800">Departments</h2>
            <div className="flex gap-2">
              <button
                onClick={() => {
                  if (allDeptsSelected || (selectedDeptIds.size > 0 && allDeptIds.length === 0)) {
                    setSelectedDeptIds(new Set());
                  } else {
                    setSelectedDeptIds(new Set(allDeptIds));
                  }
                }}
                disabled={isRemoving || (allDeptIds.length === 0 && selectedDeptIds.size === 0)}
                className="text-sm flex items-center gap-1 bg-white border border-gray-200 px-2 py-1 rounded text-gray-700 hover:bg-gray-50 disabled:opacity-50"
              >
                {allDeptsSelected || (selectedDeptIds.size > 0 && allDeptIds.length === 0) ? 'Unselect All' : 'Select All'}
              </button>
              {selectedDeptIds.size > 0 && (
                <button
                  onClick={handleBulkDeleteDepts}
                  disabled={isRemoving}
                  className="text-sm flex items-center gap-1 bg-red-50 border border-red-200 px-2 py-1 rounded text-red-700 hover:bg-red-100 disabled:opacity-50"
                >
                  <Trash2 size={14} /> Remove ({selectedDeptIds.size})
                </button>
              )}
              <button
                onClick={() => {
                  setEditingDept(null);
                  setDeptParentId('');
                  setIsDeptModalOpen(true);
                }}
                className="text-sm flex items-center gap-1 bg-white border border-gray-200 px-2 py-1 rounded text-gray-700 hover:bg-gray-50"
              >
                <Plus size={14} /> Add Folder
              </button>
            </div>
          </div>
          <div className="p-4 overflow-y-auto flex-1">
            {loading ? (
              <p className="text-gray-500 text-sm text-center mt-8">Loading departments...</p>
            ) : departments.length === 0 ? (
              <p className="text-gray-500 text-sm text-center mt-8">No departments found.</p>
            ) : (
              renderTree(departments)
            )}
          </div>
        </div>

        {/* Files Area */}
        <div className="w-full lg:w-2/3 bg-white border border-gray-200 rounded-xl shadow-sm">
          {selectedDept ? (
            <div className="flex flex-col h-full">
              <div className="p-4 border-b border-gray-100 flex items-center justify-between bg-gray-50 rounded-t-xl">
                <div>
                  <h2 className="font-semibold text-gray-800 flex items-center gap-2">
                    <FolderOpen size={18} className="text-yellow-500" />
                    {selectedDept.name}
                  </h2>
                  <p className="text-xs text-gray-500 mt-1">{selectedDept.files?.length || 0} files in this folder</p>
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      if (allDeptFilesSelected || (selectedFileIds.size > 0 && deptFileIds.length === 0)) {
                        setSelectedFileIds(new Set());
                      } else {
                        setSelectedFileIds(new Set(deptFileIds));
                      }
                    }}
                    disabled={isRemoving || (deptFileIds.length === 0 && selectedFileIds.size === 0)}
                    className="text-sm flex items-center gap-1 bg-white border border-gray-200 px-3 py-1.5 rounded text-gray-700 hover:bg-gray-50 font-medium disabled:opacity-50"
                  >
                    {allDeptFilesSelected || (selectedFileIds.size > 0 && deptFileIds.length === 0)
                      ? 'Unselect All'
                      : `Select All (${deptFileIds.length})`}
                  </button>
                  {selectedFileIds.size > 0 && (
                    <button
                      onClick={handleBulkDeleteFiles}
                      disabled={isRemoving}
                      className="admin-btn flex items-center gap-2 disabled:opacity-50"
                      style={{ background: isRemoving ? 'var(--color-gray-400)' : 'var(--color-red-600)', color: 'white', border: 'none' }}
                    >
                      <Trash2 size={16} /> Remove Selected ({selectedFileIds.size})
                    </button>
                  )}
                  <button
                    onClick={() => setIsFileModalOpen(true)}
                    className="admin-btn admin-btn--primary flex items-center gap-2"
                  >
                    <Plus size={16} /> Upload File
                  </button>
                </div>
              </div>
              <div className="p-4 overflow-y-auto" style={{ minHeight: '400px' }}>
                {!selectedDept.files || selectedDept.files.length === 0 ? (
                  <div className="text-center py-16 text-gray-400 border-2 border-dashed border-gray-100 rounded-xl">
                    <FileText size={48} className="mx-auto mb-4 opacity-50" />
                    <p className="font-medium">No files in this folder.</p>
                    <p className="text-sm mt-1">Click "Upload File" to add files here.</p>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
                    {selectedDept.files.map((file) => {
                      const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
                      const isPdf = ext === 'pdf';
                      const isDoc = ['doc', 'docx'].includes(ext);
                      const iconColor = isPdf ? 'text-red-500' : isDoc ? 'text-blue-600' : 'text-gray-500';
                      const createdLabel = file.created_at
                        ? new Date(file.created_at).toLocaleDateString('en-PH', { year: 'numeric', month: 'short', day: 'numeric' })
                        : 'Migrated file';
                      return (
                        <div
                          key={file.id}
                          data-cache-anchor-id={`file:${file.id}`}
                          className={`border rounded-xl p-3 flex items-start gap-3 group transition-all hover:shadow-md relative ${
                            file.is_active ? 'border-gray-200 bg-white' : 'border-gray-100 bg-gray-50 opacity-60'
                          } ${highlightedId === `file:${file.id}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : ''}`}
                          style={{ border: selectedFileIds.has(file.id) ? '2px solid var(--color-navy)' : undefined }}
                        >
                          <div style={{ position: 'absolute', top: 8, right: 8, zIndex: 10 }}>
                            <input
                              type="checkbox"
                              checked={selectedFileIds.has(file.id)}
                              disabled={isRemoving}
                              onChange={(e) => {
                                const newSelected = new Set(selectedFileIds);
                                if (e.target.checked) newSelected.add(file.id);
                                else newSelected.delete(file.id);
                                setSelectedFileIds(newSelected);
                              }}
                            />
                          </div>
                          <div className={`shrink-0 mt-0.5 ${iconColor}`}>
                            <FileText size={22} />
                          </div>
                          <div className="flex-1 min-w-0">
                            <h4 className="font-semibold text-gray-900 text-sm leading-snug" style={{ wordBreak: 'break-word' }}>{file.name}</h4>
                            <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                              <span
                                className={`text-[10px] font-bold uppercase px-1.5 py-0.5 rounded ${
                                  isPdf ? 'bg-red-50 text-red-600' : isDoc ? 'bg-blue-50 text-blue-600' : 'bg-gray-100 text-gray-600'
                                }`}
                              >
                                {ext || 'file'}
                              </span>
                              {!file.is_active && (
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-yellow-50 text-yellow-700">Hidden</span>
                              )}
                              <span className="text-[10px] text-gray-400">{createdLabel}</span>
                            </div>
                            <div className="flex items-center gap-2 mt-2">
                              <a
                                href={file.file}
                                target="_blank"
                                rel="noreferrer"
                                className="text-xs font-medium text-blue-600 bg-blue-50 px-2 py-1 rounded hover:bg-blue-100"
                                onClick={(e) => e.stopPropagation()}
                              >
                                Open
                              </a>
                              <button
                                onClick={() => handleDeleteFile(file.id)}
                                disabled={isRemoving}
                                className="text-xs font-medium text-red-600 bg-red-50 px-2 py-1 rounded hover:bg-red-100 opacity-0 group-hover:opacity-100 transition-opacity cursor-pointer border-none disabled:opacity-50"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center h-full text-gray-400 py-32">
              <FolderOpen size={64} className="mb-4 opacity-30" />
              <p className="text-lg font-medium text-gray-500">Select a folder</p>
              <p className="text-sm text-gray-400">Click a department on the left to view its files.</p>
            </div>
          )}
        </div>
      </div>

      {/* Dept Modal */}
      {isDeptModalOpen && createPortal(
        <div className="fixed backdrop-blur-sm inset-0 bg-black/60 flex items-center justify-center z-[10000] p-4 animate-modal-overlay" onClick={() => { if (!isSavingDept) setIsDeptModalOpen(false); }}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden flex flex-col animate-modal-card max-h-[90vh]" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
              <h2 className="text-lg font-bold text-gray-900">{editingDept ? 'Edit Folder' : 'Add Folder'}</h2>
              <button type="button" disabled={isSavingDept} onClick={() => { if (!isSavingDept) setIsDeptModalOpen(false); }} className="text-gray-400 hover:text-gray-600 disabled:opacity-40 text-2xl leading-none cursor-pointer">×</button>
            </div>
            <form onSubmit={handleSaveDept} className="p-4 flex flex-col gap-4 overflow-y-auto">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Folder Name</label>
                <input required type="text" name="name" maxLength={200} defaultValue={editingDept?.name || ''} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Parent Folder (Optional)</label>
                <ScrollableSelect
                  value={deptParentId}
                  options={parentFolderOptions}
                  onChange={setDeptParentId}
                  placeholder={loading ? 'Loading folders...' : '-- None (Root Folder) --'}
                  ariaLabel="Parent Folder"
                  menuMaxHeightClass="max-h-48"
                  className="w-full"
                />
                <p className="text-xs text-gray-500 mt-1">Select a parent folder to nest this department inside it.</p>
              </div>
              <div className="flex justify-end gap-2 mt-4 pt-4 border-t border-gray-100">
                <button type="button" onClick={() => setIsDeptModalOpen(false)} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg" disabled={isSavingDept}>Cancel</button>
                <button type="submit" className="px-4 py-2 text-sm font-medium text-white bg-blue-900 rounded-lg flex items-center gap-2" disabled={isSavingDept}>
                  {isSavingDept ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> : null}
                  Save
                </button>
              </div>
            </form>
          </div>
        </div>,
        document.body,
      )}

      {/* File Modal */}
      {isFileModalOpen && createPortal(
        <div className="fixed backdrop-blur-sm inset-0 bg-black/60 flex items-center justify-center z-[10000] p-4 animate-modal-overlay" onClick={() => { if (!isUploadingFile) { setIsFileModalOpen(false); setSelectedFile(null); } }}>
          <div className="bg-white rounded-xl shadow-xl w-full max-w-md overflow-hidden flex flex-col max-h-[90vh] animate-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="p-4 border-b border-gray-100 flex items-center justify-between flex-shrink-0">
              <h2 className="text-lg font-bold text-gray-900">Upload File to {selectedDept?.name}</h2>
              <button type="button" disabled={isUploadingFile} onClick={() => { if (!isUploadingFile) { setIsFileModalOpen(false); setSelectedFile(null); } }} className="text-gray-400 hover:text-gray-600 disabled:opacity-40 text-2xl leading-none cursor-pointer">×</button>
            </div>
            <form onSubmit={handleUploadFile} className="p-4 flex flex-col gap-4 overflow-y-auto">
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">Name</label>
                <input required type="text" name="name" maxLength={200} className="w-full px-3 py-2 border border-gray-200 rounded-lg" />
              </div>
              <div>
                <label className="block text-sm font-semibold text-gray-700 mb-1">File</label>
                <DragDropFileUpload
                  accept="*/*"
                  multiple={false}
                  maxSizeMB={20}
                  onFilesSelected={(files) => setSelectedFile(files[0])}
                  label="Click to upload file or drag and drop"
                  subLabel="Maximum file size: 20MB"
                />
                {selectedFile && (
                  <p className="text-sm font-medium text-green-600 mt-2">
                    Selected: {selectedFile.name}
                  </p>
                )}
              </div>
              <label className="flex items-center gap-2 cursor-pointer mt-2">
                <input type="checkbox" name="is_active" defaultChecked={true} className="w-4 h-4 rounded border-gray-300 text-blue-600 focus:ring-blue-600" />
                <span className="text-sm font-medium text-gray-700">File is Active</span>
              </label>
              <div className="flex justify-end gap-2 mt-4 pt-4 border-t border-gray-100">
                <button type="button" onClick={() => { setIsFileModalOpen(false); setSelectedFile(null); }} className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-200 rounded-lg" disabled={isUploadingFile}>Cancel</button>
                <button type="submit" className="px-4 py-2 text-sm font-medium text-white bg-blue-900 rounded-lg flex items-center gap-2" disabled={!selectedFile || isUploadingFile}>
                  {isUploadingFile ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> : null}
                  Upload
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
