import { Archive, RotateCcw } from 'lucide-react';
import type { AcquisitionBatch } from '@/src/Endpoints/batchApi';

export interface ArchivedBatchesTableProps {
  archivedBatches: AcquisitionBatch[];
  selectedBatchIds: Set<number>;
  highlightedId: string | null;
  isRemoving: boolean;
  reopeningIds: Set<string>;
  onToggleSelectAll: (checked: boolean) => void;
  onToggleSelectOne: (batchId: number, checked: boolean) => void;
  onReopenBatch: (batch: AcquisitionBatch) => void;
  onRemoveBatch: (batch: AcquisitionBatch) => void;
}

export function ArchivedBatchesTable({
  archivedBatches,
  selectedBatchIds,
  highlightedId,
  isRemoving,
  reopeningIds,
  onToggleSelectAll,
  onToggleSelectOne,
  onReopenBatch,
  onRemoveBatch,
}: ArchivedBatchesTableProps) {
  if (archivedBatches.length === 0) {
    return (
      <div className="p-10 text-center text-gray-400">
        <Archive size={40} className="mx-auto mb-3 text-gray-300" />
        <p className="font-medium">No archived batches found.</p>
        <p className="text-sm mt-1">Batches you archive will appear here.</p>
      </div>
    );
  }

  return (
    <div className="admin-table-scroll">
      <table className="admin-table">
        <thead>
          <tr>
            <th style={{ width: '40px', textAlign: 'center' }}>
              <input
                type="checkbox"
                checked={archivedBatches.length > 0 && archivedBatches.every((b) => selectedBatchIds.has(b.id))}
                disabled={isRemoving}
                className="disabled:opacity-50"
                onChange={(e) => onToggleSelectAll(e.target.checked)}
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
            const isSelected = selectedBatchIds.has(batch.id);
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
                    onChange={(e) => onToggleSelectOne(batch.id, e.target.checked)}
                  />
                </td>
                <td style={{ fontWeight: 500 }}>{batch.name}</td>
                <td style={{ color: 'var(--color-gray-500)', fontSize: '0.875rem' }}>
                  {batch.description || <span className="text-gray-300 italic">No description</span>}
                </td>
                <td>{batch.book_count || 0}</td>
                <td style={{ color: 'var(--color-gray-500)', fontSize: '0.85rem' }}>
                  {new Date(batch.opened_at).toLocaleDateString()}
                </td>
                <td style={{ color: 'var(--color-gray-500)', fontSize: '0.85rem' }}>
                  {batch.closed_at ? new Date(batch.closed_at).toLocaleDateString() : '—'}
                </td>
                <td>
                  <div className="flex justify-end">
                    <button
                      className="admin-btn admin-btn--secondary disabled:opacity-40"
                      disabled={reopeningIds.has(`batch:${batch.id}`)}
                      style={{ fontSize: '0.8rem', display: 'flex', alignItems: 'center', gap: '6px' }}
                      onClick={() => onReopenBatch(batch)}
                    >
                      <RotateCcw size={14} /> Reopen
                    </button>
                    <button
                      className="admin-btn disabled:opacity-50"
                      disabled={isRemoving}
                      style={{
                        background: isRemoving ? 'var(--color-gray-400)' : 'var(--color-red-600)',
                        color: 'white',
                        border: 'none',
                        fontSize: '0.8rem',
                        display: 'flex',
                        alignItems: 'center',
                        gap: '6px',
                      }}
                      onClick={() => onRemoveBatch(batch)}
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
  );
}
