import { useState, useEffect, useMemo, useRef } from 'react';
import { Archive, RotateCcw, RefreshCw } from 'lucide-react';
import { batchApi, AcquisitionBatch } from '@/src/Endpoints/batchApi';
import { reportApi } from '@/src/Endpoints/reportApi';
import { useToast } from '@/src/Hooks/useToast';
import { useUndoDelete } from '@/src/Hooks/useUndoDelete';
import { UndoDeleteToast } from '@/src/Components/Shared/UndoDeleteToast';
import { useCachedQuery, revalidateCacheByPrefix } from '@/src/Hooks/useCachedQuery';
import { useModalSafeCmsSync, usePersistentState, useScrollRestoration } from '@/src/Hooks';
import { bulkApi } from '@/src/Endpoints/bulkApi';
import { dedupById, processInChunks } from '@/src/Libs/chunkUtils';

type ArchiveType = 'batches' | 'reports';
type ArchivedReportsResponse = Awaited<ReturnType<typeof reportApi.getArchivedReports>>;

const isArchiveType = (value: unknown): value is ArchiveType =>
  value === 'batches' || value === 'reports';

export function ArchivesManager({ active }: { active: boolean }) {
  const [archiveType, setArchiveType] = usePersistentState<ArchiveType>(
    'admin:archives:type',
    'batches',
    { validate: isArchiveType },
  );
  const [selectedArchivedBatchIds, setSelectedArchivedBatchIds] = useState<Set<number>>(new Set());
  const [selectedArchivedReportIds, setSelectedArchivedReportIds] = useState<Set<number>>(new Set());
  const [isRemoving, setIsRemoving] = useState(false);
  const [reopeningIds, setReopeningIds] = useState<Set<string>>(new Set());

  const { showToast, upsertToast, updateToast, removeToast } = useToast();
  const { undoState, triggerDelete, cancelDelete, executeNow } = useUndoDelete();

  const {
    data: cachedBatches,
    isLoading: batchesLoading,
    error: batchesError,
    refetch: refetchBatches,
    mutate: mutateBatches,
  } = useCachedQuery<AcquisitionBatch[]>({
    key: 'admin:batches',
    fetcher: () => batchApi.getAllBatches(),
    staleTimeMs: 30_000,
    persistStorage: true,
    enabled: active,
    listenCmsUpdate: false,
  });

  const {
    data: cachedArchivedReports,
    isLoading: reportsLoading,
    error: reportsError,
    refetch: refetchArchivedReports,
    mutate: mutateArchivedReports,
  } = useCachedQuery<ArchivedReportsResponse>({
    key: 'admin:archives:reports',
    fetcher: () => reportApi.getArchivedReports(),
    staleTimeMs: 30_000,
    persistStorage: true,
    enabled: active,
    listenCmsUpdate: false,
  });

  const batchesRef = useRef<AcquisitionBatch[]>(cachedBatches ?? []);
  batchesRef.current = cachedBatches ?? [];

  const cachedArchivedReportsRef = useRef<ArchivedReportsResponse | undefined>(cachedArchivedReports);
  cachedArchivedReportsRef.current = cachedArchivedReports;

  const archivedBatches = useMemo(
    () => (cachedBatches ?? []).filter((b) => b.status === 'archived'),
    [cachedBatches],
  );
  const archivedReports = useMemo(
    () => cachedArchivedReports?.results ?? [],
    [cachedArchivedReports],
  );
  const archivesLoading =
    (batchesLoading && !cachedBatches) || (reportsLoading && !cachedArchivedReports);

  const {
    captureNow,
    restoreNow,
    highlightedId,
    setLastAnchorId,
  } = useScrollRestoration({
    storageKey: `admin:archives:${archiveType}`,
    isReady: active && !archivesLoading,
  });

  const { markLocalSave } = useModalSafeCmsSync({
    enabled: active,
    isBusy: isRemoving || Boolean(undoState?.isOpen),
    captureNow,
    restoreNow,
    onSync: () => Promise.all([refetchBatches(), refetchArchivedReports()]),
  });

  useEffect(() => {
    if (batchesError) {
      showToast('Failed to load archived batches', 'error');
    }
  }, [batchesError, showToast]);

  useEffect(() => {
    if (reportsError) {
      showToast('Failed to load archived reports', 'error');
    }
  }, [reportsError, showToast]);

  const sortByCreatedDesc = <T extends { created_at?: string }>(items: T[]): T[] =>
    [...items].sort(
      (a, b) => new Date(b.created_at || 0).getTime() - new Date(a.created_at || 0).getTime(),
    );

  const handleBulkDeleteArchivedBatches = () => {
    if (selectedArchivedBatchIds.size === 0) return;
    const count = selectedArchivedBatchIds.size;
    const ids = Array.from<number>(selectedArchivedBatchIds);
    const idSet = new Set(ids);
    const itemsToDelete = archivedBatches.filter((b) => idSet.has(b.id));

    captureNow(null);
    mutateBatches(batchesRef.current.filter((b) => !idSet.has(b.id)));
    setSelectedArchivedBatchIds(new Set());

    triggerDelete(
      `${count} archived batch(es)`,
      async () => {
        setIsRemoving(true);
        const toastId = showToast(`Removing ${count} archived batch(es)...`, 'loading');
        try {
          const res = await bulkApi.delete('BATCH', ids);
          markLocalSave();
          revalidateCacheByPrefix('admin:batch');
          revalidateCacheByPrefix('admin:dashboard');
          revalidateCacheByPrefix('admin:recycle-bin');
          const deletedCount = res?.deleted_count ?? count;
          const errorCount = res?.error_count ?? 0;
          if (errorCount > 0) {
            await refetchBatches();
            showToast(
              `Moved ${deletedCount} archived batch(es) to Recycle Bin; ${errorCount} failed`,
              deletedCount > 0 ? 'warning' : 'error',
            );
          } else {
            showToast(`Moved ${deletedCount} archived batch(es) to Recycle Bin`, 'success');
          }
        } catch {
          mutateBatches(sortByCreatedDesc(dedupById([...batchesRef.current, ...itemsToDelete])));
          showToast('Failed to remove selected archived batches', 'error');
        } finally {
          setIsRemoving(false);
          removeToast(toastId);
        }
      },
      () => {
        mutateBatches(sortByCreatedDesc(dedupById([...batchesRef.current, ...itemsToDelete])));
        showToast('Bulk batch removal undone', 'success');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow();
          });
        });
      }
    );
  };

  const handleBulkDeleteArchivedReports = () => {
    if (selectedArchivedReportIds.size === 0) return;
    const count = selectedArchivedReportIds.size;
    const ids = Array.from<number>(selectedArchivedReportIds);
    const idSet = new Set(ids);
    const itemsToDelete = archivedReports.filter((r) => idSet.has(r.id));

    captureNow(null);
    if (cachedArchivedReportsRef.current) {
      mutateArchivedReports({
        ...cachedArchivedReportsRef.current,
        results: (cachedArchivedReportsRef.current.results || []).filter(
          (r) => !idSet.has(r.id),
        ),
      });
    }
    setSelectedArchivedReportIds(new Set());

    triggerDelete(
      `${count} archived report(s)`,
      async () => {
        setIsRemoving(true);
        const toastId = showToast(`Removing ${count} archived report(s)...`, 'loading');
        try {
          const res = await bulkApi.delete('REPORT', ids);
          markLocalSave();
          revalidateCacheByPrefix('admin:archives');
          revalidateCacheByPrefix('admin:reports');
          revalidateCacheByPrefix('admin:recycle-bin');
          const deletedCount = res?.deleted_count ?? count;
          const errorCount = res?.error_count ?? 0;
          if (errorCount > 0) {
            await refetchArchivedReports();
            showToast(
              `Moved ${deletedCount} archived report(s) to Recycle Bin; ${errorCount} failed`,
              deletedCount > 0 ? 'warning' : 'error',
            );
          } else {
            showToast(`Moved ${deletedCount} archived report(s) to Recycle Bin`, 'success');
          }
        } catch {
          if (cachedArchivedReportsRef.current) {
            mutateArchivedReports({
              ...cachedArchivedReportsRef.current,
              results: sortByCreatedDesc(
                dedupById([
                  ...(cachedArchivedReportsRef.current.results || []),
                  ...itemsToDelete,
                ]),
              ),
            });
          }
          showToast('Failed to remove selected archived reports', 'error');
        } finally {
          setIsRemoving(false);
          removeToast(toastId);
        }
      },
      () => {
        if (cachedArchivedReportsRef.current) {
          mutateArchivedReports({
            ...cachedArchivedReportsRef.current,
            results: sortByCreatedDesc(
              dedupById([
                ...(cachedArchivedReportsRef.current.results || []),
                ...itemsToDelete,
              ]),
            ),
          });
        }
        showToast('Bulk report removal undone', 'success');
        requestAnimationFrame(() => {
          requestAnimationFrame(() => {
            restoreNow();
          });
        });
      }
    );
  };

  const handleBulkReopenBatches = async () => {
    if (selectedArchivedBatchIds.size === 0) return;
    const count = selectedArchivedBatchIds.size;
    const ids = Array.from<number>(selectedArchivedBatchIds);
    const idSet = new Set(ids);

    captureNow(null);
    mutateBatches(
      batchesRef.current.map((b) => (idSet.has(b.id) ? { ...b, status: 'open' as const } : b)),
    );
    setSelectedArchivedBatchIds(new Set());

    const bulkToastId = `archives-reopen-batches-${Date.now()}`;
    upsertToast(bulkToastId, `Reopening 0 / ${count} batches...`, 'loading');
    try {
      await processInChunks(
        ids,
        10,
        (id: number) => batchApi.reopenBatch(id),
        (_, __, c) => upsertToast(bulkToastId, `Reopening ${c} / ${count} batches...`, 'loading'),
      );
      markLocalSave();
      revalidateCacheByPrefix('admin:batch');
      revalidateCacheByPrefix('admin:dashboard');
      updateToast(bulkToastId, { message: `Reopened ${count} batches`, type: 'success' });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          restoreNow();
        });
      });
    } catch {
      mutateBatches(
        batchesRef.current.map((b) => (idSet.has(b.id) ? { ...b, status: 'archived' as const } : b)),
      );
      updateToast(bulkToastId, { message: 'Failed to reopen some batches', type: 'error' });
    }
  };

  const handleBulkUnarchiveReports = async () => {
    if (selectedArchivedReportIds.size === 0) return;
    const count = selectedArchivedReportIds.size;
    const ids = Array.from<number>(selectedArchivedReportIds);
    const itemsToRestore = archivedReports.filter((r) => selectedArchivedReportIds.has(r.id));

    captureNow(null);
    if (cachedArchivedReportsRef.current) {
      mutateArchivedReports({
        ...cachedArchivedReportsRef.current,
        results: (cachedArchivedReportsRef.current.results || []).filter(
          (r) => !selectedArchivedReportIds.has(r.id),
        ),
      });
    }
    setSelectedArchivedReportIds(new Set());

    const bulkReportToastId = `archives-unarchive-reports-${Date.now()}`;
    upsertToast(bulkReportToastId, `Reopening 0 / ${count} reports...`, 'loading');
    try {
      await processInChunks(
        ids,
        10,
        (id: number) => reportApi.unarchiveReport(id),
        (_, __, c) => upsertToast(bulkReportToastId, `Reopening ${c} / ${count} reports...`, 'loading'),
      );
      markLocalSave();
      revalidateCacheByPrefix('admin:archives');
      updateToast(bulkReportToastId, { message: `Unarchived ${count} reports`, type: 'success' });
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          restoreNow();
        });
      });
    } catch {
      if (cachedArchivedReportsRef.current) {
        mutateArchivedReports({
          ...cachedArchivedReportsRef.current,
          results: [...(cachedArchivedReportsRef.current.results || []), ...itemsToRestore],
        });
      }
      updateToast(bulkReportToastId, { message: 'Failed to unarchive some reports', type: 'error' });
    }
  };

  if (!active) return null;

  return (
    <>
      <UndoDeleteToast 
        undoState={undoState} 
        onUndo={cancelDelete} 
        onExecuteNow={executeNow} 
      />
      <div className="bg-white rounded-2xl border border-gray-200 shadow-sm overflow-hidden animate-in">
        <div className="p-6 md:p-8 border-b border-gray-100 flex flex-col xl:flex-row justify-between xl:items-center gap-4 items-start">
          <div>
            <h2 className="text-xl font-bold text-gray-800 mb-1 flex items-center gap-2"><Archive size={22} className="text-gray-500" /> Archives</h2>
            <p className="text-sm text-gray-500">Manage archived batches and reports. Use Reopen to return items to active status.</p>
          </div>
          <div className="flex bg-gray-100 p-1 rounded-lg">
            <button 
              onClick={() => setArchiveType('batches')}
              className={`px-4 py-1.5 text-sm font-semibold rounded-md transition-colors ${archiveType === 'batches' ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            >
              Batches
            </button>
            <button 
              onClick={() => setArchiveType('reports')}
              className={`px-4 py-1.5 text-sm font-semibold rounded-md transition-colors ${archiveType === 'reports' ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            >
              Reports
            </button>
          </div>
        </div>
        
        {/* Action Bar */}
        {(archiveType === 'batches' ? selectedArchivedBatchIds.size > 0 : selectedArchivedReportIds.size > 0) && (
          <div className="px-6 py-3 bg-gray-50 border-b border-gray-100 flex items-center gap-3">
            <span className="text-sm font-semibold text-gray-700">
              {archiveType === 'batches' ? selectedArchivedBatchIds.size : selectedArchivedReportIds.size} selected
            </span>
            <button 
              onClick={archiveType === 'batches' ? handleBulkReopenBatches : handleBulkUnarchiveReports}
              className="admin-btn admin-btn--secondary flex items-center gap-1 !py-1.5"
            >
              <RotateCcw size={14} /> Reopen Selected
            </button>
            <button 
              onClick={archiveType === 'batches' ? handleBulkDeleteArchivedBatches : handleBulkDeleteArchivedReports}
              disabled={isRemoving}
              className="admin-btn flex items-center gap-1 !py-1.5 disabled:opacity-50"
              style={{ background: isRemoving ? 'var(--color-gray-400)' : 'var(--color-red-600)', color: 'white', border: 'none' }}
            >
              <Archive size={14} /> Remove Permanently
            </button>
          </div>
        )}

        {archivesLoading ? (
          <div className="p-10 text-center text-gray-400 flex items-center justify-center gap-2"><RefreshCw size={20} className="animate-spin" /> Loading archives...</div>
        ) : archiveType === 'batches' ? (
          archivedBatches.length === 0 ? (
            <div className="p-10 text-center text-gray-400">
              <Archive size={40} className="mx-auto mb-3 text-gray-300" />
              <p className="font-medium">No archived batches found.</p>
              <p className="text-sm mt-1">Batches you archive will appear here.</p>
            </div>
          ) : (
            <div className="admin-table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th style={{ width: '40px', textAlign: 'center' }}>
                      <input 
                        type="checkbox"
                        checked={archivedBatches.length > 0 && archivedBatches.every(b => selectedArchivedBatchIds.has(b.id))}
                        disabled={isRemoving}
                        className="disabled:opacity-50"
                        onChange={(e) => {
                          const newSet = new Set(selectedArchivedBatchIds);
                          if (e.target.checked) archivedBatches.forEach(b => newSet.add(b.id));
                          else archivedBatches.forEach(b => newSet.delete(b.id));
                          setSelectedArchivedBatchIds(newSet);
                        }}
                      />
                    </th>
                    <th>Batch Name</th>
                    <th>Description</th>
                    <th>Books</th>
                    <th>Opened</th>
                    <th>Closed</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {archivedBatches.map((batch) => {
                    const isHighlighted = highlightedId === String(batch.id);
                    const isSelected = selectedArchivedBatchIds.has(batch.id);
                    return (
                    <tr
                      key={batch.id}
                      data-cache-anchor-id={String(batch.id)}
                      className={isHighlighted ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                      style={{
                        backgroundColor: isSelected ? 'var(--color-blue-50)' : undefined,
                      }}
                    >
                      <td style={{ textAlign: 'center' }}>
                        <input 
                          type="checkbox"
                          checked={isSelected}
                          disabled={isRemoving}
                          className="disabled:opacity-50"
                          onChange={(e) => {
                            const newSet = new Set(selectedArchivedBatchIds);
                            if (e.target.checked) newSet.add(batch.id);
                            else newSet.delete(batch.id);
                            setSelectedArchivedBatchIds(newSet);
                          }}
                        />
                      </td>
                      <td style={{ fontWeight: 500 }}>{batch.name}</td>
                      <td style={{ color: 'var(--color-gray-500)', fontSize: '0.875rem' }}>{batch.description || <span className="text-gray-300 italic">No description</span>}</td>
                      <td>{batch.book_count || 0}</td>
                      <td style={{ color: 'var(--color-gray-500)', fontSize: '0.85rem' }}>{new Date(batch.opened_at).toLocaleDateString()}</td>
                      <td style={{ color: 'var(--color-gray-500)', fontSize: '0.85rem' }}>{batch.closed_at ? new Date(batch.closed_at).toLocaleDateString() : '—'}</td>
                      <td>
                        <div className="flex justify-end">
                          <button
                            className="admin-btn admin-btn--secondary disabled:opacity-40"
                            disabled={reopeningIds.has(`batch:${batch.id}`)}
                            style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                            onClick={async () => {
                              const lockKey = `batch:${batch.id}`;
                              if (reopeningIds.has(lockKey)) return;
                              setReopeningIds((prev) => new Set(prev).add(lockKey));
                              const toastId = `archives-reopen-${lockKey}-${Date.now()}`;
                              upsertToast(toastId, `Reopening batch "${batch.name}"...`, 'loading');
                              captureNow(batch.id);
                              try {
                                await batchApi.reopenBatch(batch.id);
                                markLocalSave();
                                mutateBatches(
                                  batchesRef.current.map((b) =>
                                    b.id === batch.id ? { ...b, status: 'open' as const } : b,
                                  ),
                                );
                                revalidateCacheByPrefix('admin:batch');
                                revalidateCacheByPrefix('admin:dashboard');
                                updateToast(toastId, { message: 'Batch reopened successfully', type: 'success' });
                                requestAnimationFrame(() => {
                                  requestAnimationFrame(() => {
                                    restoreNow();
                                  });
                                });
                              } catch (err: unknown) {
                                const message = err instanceof Error ? err.message : 'Failed to reopen batch';
                                updateToast(toastId, { message, type: 'error' });
                                setLastAnchorId(batch.id);
                                requestAnimationFrame(() => {
                                  requestAnimationFrame(() => {
                                    restoreNow(batch.id);
                                  });
                                });
                              } finally {
                                setReopeningIds((prev) => {
                                  const next = new Set(prev);
                                  next.delete(lockKey);
                                  return next;
                                });
                              }
                            }}
                          >
                            <RotateCcw size={14} /> Reopen
                          </button>
                          <button
                            className="admin-btn disabled:opacity-50"
                            disabled={isRemoving}
                            style={{ background: isRemoving ? 'var(--color-gray-400)' : 'var(--color-red-600)', color: 'white', border: 'none', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                            onClick={() => {
                              captureNow(batch.id);
                              const newSet = new Set([batch.id]);
                              setSelectedArchivedBatchIds(newSet);
                              triggerDelete(
                                `Archived batch "${batch.name}"`,
                                async () => {
                                  try {
                                    await batchApi.deleteBatch(batch.id);
                                    markLocalSave();
                                    revalidateCacheByPrefix('admin:batch');
                                    revalidateCacheByPrefix('admin:dashboard');
                                  } catch {
                                    mutateBatches(sortByCreatedDesc([...batchesRef.current, batch]));
                                    setLastAnchorId(batch.id);
                                    requestAnimationFrame(() => {
                                      requestAnimationFrame(() => {
                                        restoreNow(batch.id);
                                      });
                                    });
                                    showToast('Failed to permanently remove batch', 'error');
                                  }
                                },
                                () => {
                                  mutateBatches(sortByCreatedDesc([...batchesRef.current, batch]));
                                  setLastAnchorId(batch.id);
                                  requestAnimationFrame(() => {
                                    requestAnimationFrame(() => {
                                      restoreNow(batch.id);
                                    });
                                  });
                                  showToast('Batch permanent removal undone', 'success');
                                }
                              );
                              mutateBatches(batchesRef.current.filter((b) => b.id !== batch.id));
                            }}
                          >
                            <Archive size={14} /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        ) : (
          archivedReports.length === 0 ? (
            <div className="p-10 text-center text-gray-400">
              <Archive size={40} className="mx-auto mb-3 text-gray-300" />
              <p className="font-medium">No archived reports found.</p>
              <p className="text-sm mt-1">Reports you archive will appear here.</p>
            </div>
          ) : (
            <div className="admin-table-scroll">
              <table className="admin-table">
                <thead>
                  <tr>
                    <th style={{ width: '40px', textAlign: 'center' }}>
                      <input 
                        type="checkbox"
                        checked={archivedReports.length > 0 && archivedReports.every(r => selectedArchivedReportIds.has(r.id))}
                        disabled={isRemoving}
                        className="disabled:opacity-50"
                        onChange={(e) => {
                          const newSet = new Set(selectedArchivedReportIds);
                          if (e.target.checked) archivedReports.forEach(r => newSet.add(r.id));
                          else archivedReports.forEach(r => newSet.delete(r.id));
                          setSelectedArchivedReportIds(newSet);
                        }}
                      />
                    </th>
                    <th>Title</th>
                    <th>Type</th>
                    <th>Date Range</th>
                    <th>Generated By</th>
                    <th>Generated At</th>
                    <th className="text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {archivedReports.map((report) => {
                    const isHighlighted = highlightedId === String(report.id);
                    const isSelected = selectedArchivedReportIds.has(report.id);
                    return (
                    <tr
                      key={report.id}
                      data-cache-anchor-id={String(report.id)}
                      className={isHighlighted ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                      style={{
                        backgroundColor: isSelected ? 'var(--color-blue-50)' : undefined,
                      }}
                    >
                      <td style={{ textAlign: 'center' }}>
                        <input 
                          type="checkbox"
                          checked={isSelected}
                          disabled={isRemoving}
                          className="disabled:opacity-50"
                          onChange={(e) => {
                            const newSet = new Set(selectedArchivedReportIds);
                            if (e.target.checked) newSet.add(report.id);
                            else newSet.delete(report.id);
                            setSelectedArchivedReportIds(newSet);
                          }}
                        />
                      </td>
                      <td className="font-medium text-gray-900">{report.title}</td>
                      <td><span className="bg-blue-50 text-navy px-2 py-1 rounded-md text-xs font-semibold uppercase">{report.report_type}</span></td>
                      <td>{report.date_range.replace('-', ' ').toUpperCase()}</td>
                      <td>{report.generated_by}</td>
                      <td>{new Date(report.generated_at).toLocaleString()}</td>
                      <td>
                        <div className="flex justify-end">
                          <button
                            className="admin-btn admin-btn--secondary disabled:opacity-40"
                            disabled={reopeningIds.has(`report:${report.id}`)}
                            style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                            onClick={async () => {
                              const lockKey = `report:${report.id}`;
                              if (reopeningIds.has(lockKey)) return;
                              setReopeningIds((prev) => new Set(prev).add(lockKey));
                              const toastId = `archives-unarchive-${lockKey}-${Date.now()}`;
                              upsertToast(toastId, `Reopening report "${report.title}"...`, 'loading');
                              captureNow(report.id);
                              try {
                                await reportApi.unarchiveReport(report.id);
                                markLocalSave();
                                if (cachedArchivedReportsRef.current) {
                                  mutateArchivedReports({
                                    ...cachedArchivedReportsRef.current,
                                    results: (cachedArchivedReportsRef.current.results || []).filter(
                                      (r) => r.id !== report.id,
                                    ),
                                  });
                                }
                                revalidateCacheByPrefix('admin:archives');
                                updateToast(toastId, { message: 'Report unarchived successfully', type: 'success' });
                                requestAnimationFrame(() => {
                                  requestAnimationFrame(() => {
                                    restoreNow();
                                  });
                                });
                              } catch (err: unknown) {
                                const message = err instanceof Error ? err.message : 'Failed to unarchive report';
                                updateToast(toastId, { message, type: 'error' });
                                setLastAnchorId(report.id);
                                requestAnimationFrame(() => {
                                  requestAnimationFrame(() => {
                                    restoreNow(report.id);
                                  });
                                });
                              } finally {
                                setReopeningIds((prev) => {
                                  const next = new Set(prev);
                                  next.delete(lockKey);
                                  return next;
                                });
                              }
                            }}
                          >
                            <RotateCcw size={14} /> Reopen
                          </button>
                          <button
                            className="admin-btn disabled:opacity-50"
                            disabled={isRemoving}
                            style={{ background: isRemoving ? 'var(--color-gray-400)' : 'var(--color-red-600)', color: 'white', border: 'none', fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                            onClick={() => {
                              captureNow(report.id);
                              triggerDelete(
                                `Archived report "${report.title}"`,
                                async () => {
                                  try {
                                    await reportApi.deleteReport(report.id);
                                    markLocalSave();
                                    revalidateCacheByPrefix('admin:archives');
                                  } catch {
                                    if (cachedArchivedReportsRef.current) {
                                      mutateArchivedReports({
                                        ...cachedArchivedReportsRef.current,
                                        results: sortByCreatedDesc([
                                          ...(cachedArchivedReportsRef.current.results || []),
                                          report,
                                        ]),
                                      });
                                    }
                                    setLastAnchorId(report.id);
                                    requestAnimationFrame(() => {
                                      requestAnimationFrame(() => {
                                        restoreNow(report.id);
                                      });
                                    });
                                    showToast('Failed to permanently remove report', 'error');
                                  }
                                },
                                () => {
                                  if (cachedArchivedReportsRef.current) {
                                    mutateArchivedReports({
                                      ...cachedArchivedReportsRef.current,
                                      results: sortByCreatedDesc([
                                        ...(cachedArchivedReportsRef.current.results || []),
                                        report,
                                      ]),
                                    });
                                  }
                                  setLastAnchorId(report.id);
                                  requestAnimationFrame(() => {
                                    requestAnimationFrame(() => {
                                      restoreNow(report.id);
                                    });
                                  });
                                  showToast('Report permanent removal undone', 'success');
                                }
                              );
                              if (cachedArchivedReportsRef.current) {
                                mutateArchivedReports({
                                  ...cachedArchivedReportsRef.current,
                                  results: (cachedArchivedReportsRef.current.results || []).filter(
                                    (r) => r.id !== report.id,
                                  ),
                                });
                              }
                            }}
                          >
                            <Archive size={14} /> Remove
                          </button>
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )
        )}
      </div>
    </>
  );
}
