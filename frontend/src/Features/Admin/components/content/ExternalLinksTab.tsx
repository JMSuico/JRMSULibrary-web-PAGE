import React from 'react';
import type { ManagedLink } from '@/src/Endpoints/cmsApi';
import { Edit2, LayoutGrid, List, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { Pagination } from '@/src/Components/Shared/Pagination';
import { PAGE_SIZE_OPTIONS, type UsePaginationResult } from '@/src/Hooks/usePagination';

export interface ExternalLinksTabProps {
  sortedLinks: ManagedLink[];
  pagination: UsePaginationResult<ManagedLink>;
  linksViewMode: 'table' | 'card';
  selectedLinkIds: Set<number>;
  draggedLinkId: number | null;
  isRemoving: boolean;
  highlightedId: string | null;
  onChangeViewMode: (mode: 'table' | 'card') => void;
  onChangeSelectedLinkIds: (next: Set<number>) => void;
  onBulkDeleteLinks: () => void;
  onSeedDefaultLinks: () => void;
  onAddLink: () => void;
  onEditLink: (link: ManagedLink) => void;
  onDeleteLink: (id: number) => void;
  onDragStart: (e: React.DragEvent, id: number) => void;
  onDragOver: (e: React.DragEvent) => void;
  onDrop: (e: React.DragEvent, targetId: number) => void;
}

export function ExternalLinksTab({
  sortedLinks,
  pagination,
  linksViewMode,
  selectedLinkIds,
  draggedLinkId,
  isRemoving,
  highlightedId,
  onChangeViewMode,
  onChangeSelectedLinkIds,
  onBulkDeleteLinks,
  onSeedDefaultLinks,
  onAddLink,
  onEditLink,
  onDeleteLink,
  onDragStart,
  onDragOver,
  onDrop,
}: ExternalLinksTabProps) {
  const currentLinks = pagination.paginatedItems;
  const allLinksSelected =
    sortedLinks.length > 0 && sortedLinks.every((l) => selectedLinkIds.has(l.id));

  return (
    <div>
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4 mb-4">
        <div className="flex items-center gap-2 bg-gray-100 p-1 rounded-lg">
          <button
            onClick={() => onChangeViewMode('table')}
            className={`p-1.5 rounded flex items-center justify-center transition-colors ${linksViewMode === 'table' ? 'bg-white text-navy shadow-sm' : 'text-gray-500 hover:text-gray-700'}`}
            title="Table View"
          >
            <List size={18} />
          </button>
          <button
            onClick={() => onChangeViewMode('card')}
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
                onChangeSelectedLinkIds(new Set());
              } else {
                onChangeSelectedLinkIds(new Set(sortedLinks.map((l) => l.id)));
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
              onClick={onBulkDeleteLinks}
              disabled={isRemoving}
            >
              <Trash2 size={16} /> Remove Selected ({selectedLinkIds.size})
            </button>
          )}
          <button
            className="admin-btn admin-btn--primary flex items-center gap-2 w-full sm:w-auto justify-center"
            style={{ background: 'var(--color-navy-mid)' }}
            onClick={onSeedDefaultLinks}
          >
            <RefreshCw size={16} /> Import Defaults
          </button>
          <button
            className="admin-btn admin-btn--primary flex items-center gap-2 w-full sm:w-auto justify-center"
            onClick={onAddLink}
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
                      onChangeSelectedLinkIds(newSelected);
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
                  onDragStart={(e) => onDragStart(e, link.id)}
                  onDragOver={onDragOver}
                  onDrop={(e) => onDrop(e, link.id)}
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
                        onChangeSelectedLinkIds(newSelected);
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
                    <button onClick={() => onEditLink(link)} style={{ padding: '6px', backgroundColor: 'color-mix(in srgb, var(--color-blue) 10%, transparent)', color: 'var(--color-blue)', borderRadius: '4px' }}><Edit2 size={16} /></button>
                    <button onClick={() => onDeleteLink(link.id)} style={{ padding: '6px', backgroundColor: 'var(--color-red-50)', color: 'var(--color-red-700)', borderRadius: '4px' }}><Trash2 size={16} /></button>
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
              onDragStart={(e) => onDragStart(e, link.id)}
              onDragOver={onDragOver}
              onDrop={(e) => onDrop(e, link.id)}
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
                    onChangeSelectedLinkIds(newSelected);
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
                <button onClick={() => onEditLink(link)} className="flex-1 flex items-center justify-center gap-2 py-1.5 bg-blue-50 text-blue-700 rounded-md hover:bg-blue-100 transition-colors text-sm font-medium">
                  <Edit2 size={14} /> Edit
                </button>
                <button onClick={() => onDeleteLink(link.id)} className="flex-1 flex items-center justify-center gap-2 py-1.5 bg-red-50 text-red-700 rounded-md hover:bg-red-100 transition-colors text-sm font-medium">
                  <Trash2 size={14} /> Delete
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      {pagination.totalItems > 0 && (
        <div className="mt-6 border-t border-gray-100 pt-4">
          <Pagination
            currentPage={pagination.currentPage}
            totalPages={pagination.totalPages}
            onPageChange={pagination.setPage}
            totalItems={pagination.totalItems}
            itemsPerPage={pagination.pageSize}
            onPageSizeChange={pagination.setPageSize}
            pageSizeOptions={PAGE_SIZE_OPTIONS}
          />
        </div>
      )}
    </div>
  );
}
