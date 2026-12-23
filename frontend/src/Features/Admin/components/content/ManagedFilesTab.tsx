import React from 'react';
import type { ManagedFile } from '@/src/Endpoints/cmsApi';
import { Plus, Search, Trash2 } from 'lucide-react';
import { ProgressiveImage } from '@/src/Components/Shared/ProgressiveImage';

export type ManagedFileTabKey = 'files' | 'org_structure' | 'excellence';
export type ManagedFileCategory = 'Manual' | 'OrgStructure' | 'Excellence';

export interface ManagedFileTabConfig {
  category: ManagedFileCategory;
  maxCount: number;
  showPreviewColumn: boolean;
  secondColumnHeader: string;
  addButtonLabel: string;
  limitReachedButtonLabel: string | null;
  addButtonTitle: string;
  limitReachedTitle: string;
  emptyStateMessage: string | null;
}

export const MANAGED_FILE_TAB_CONFIG: Record<ManagedFileTabKey, ManagedFileTabConfig> = {
  files: {
    category: 'Manual',
    maxCount: 1,
    showPreviewColumn: false,
    secondColumnHeader: 'File URL',
    addButtonLabel: 'Upload File',
    limitReachedButtonLabel: 'Maximum 1 file reached',
    addButtonTitle: '',
    limitReachedTitle: 'Only 1 manual file allowed. Please delete the existing one first to upload a new one.',
    emptyStateMessage: null,
  },
  org_structure: {
    category: 'OrgStructure',
    maxCount: 1,
    showPreviewColumn: true,
    secondColumnHeader: 'Preview',
    addButtonLabel: 'Add Image (Max 1)',
    limitReachedButtonLabel: null,
    addButtonTitle: 'Upload Image',
    limitReachedTitle: 'Maximum 1 image reached. Please delete the current image to upload a new one.',
    emptyStateMessage: 'No organizational structure file uploaded yet. Click "Add Image" above to upload.',
  },
  excellence: {
    category: 'Excellence',
    maxCount: 1,
    showPreviewColumn: true,
    secondColumnHeader: 'Preview',
    addButtonLabel: 'Upload Image',
    limitReachedButtonLabel: 'Maximum 1 image reached',
    addButtonTitle: 'Upload Image',
    limitReachedTitle: 'Maximum 1 image reached. Please delete the existing one first to upload a new one.',
    emptyStateMessage: null,
  },
};

export const filterFilesForTab = (
  files: ManagedFile[],
  tabKey: ManagedFileTabKey,
): ManagedFile[] => {
  const { category } = MANAGED_FILE_TAB_CONFIG[tabKey];
  return files.filter((f) => f.category === category);
};

export interface ManagedFilesTabProps {
  tabKey: ManagedFileTabKey;
  files: ManagedFile[];
  highlightedId: string | null;
  onOpenUploadModal: (category: ManagedFileCategory) => void;
  onPreviewFile: (file: ManagedFile) => void;
  onDeleteFile: (id: number) => void;
}

export function ManagedFilesTab({
  tabKey,
  files,
  highlightedId,
  onOpenUploadModal,
  onPreviewFile,
  onDeleteFile,
}: ManagedFilesTabProps) {
  const config = MANAGED_FILE_TAB_CONFIG[tabKey];
  const filteredFiles = filterFilesForTab(files, tabKey);
  const isLimitReached = filteredFiles.length >= config.maxCount;

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'flex-end', marginBottom: '16px' }}>
        <button
          className={`admin-btn flex items-center gap-2 ${isLimitReached ? 'bg-blue-300 text-white cursor-not-allowed border-none opacity-70' : 'admin-btn--primary'}`}
          onClick={() => {
            if (!isLimitReached) {
              onOpenUploadModal(config.category);
            }
          }}
          disabled={isLimitReached}
          title={isLimitReached ? config.limitReachedTitle : config.addButtonTitle}
        >
          {isLimitReached && config.limitReachedButtonLabel ? (
            config.limitReachedButtonLabel
          ) : (
            <><Plus size={16} /> {config.addButtonLabel}</>
          )}
        </button>
      </div>
      <div className="admin-table-scroll">
        <table className="admin-table">
          <thead>
            <tr>
              <th>Name</th>
              <th>{config.secondColumnHeader}</th>
              <th>Status</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredFiles.length === 0 && config.emptyStateMessage ? (
              <tr>
                <td colSpan={4} style={{ textAlign: 'center', padding: '24px', color: 'var(--color-gray-500)' }}>
                  {config.emptyStateMessage}
                </td>
              </tr>
            ) : (
              filteredFiles.map((file) => (
                <tr
                  key={file.id}
                  data-cache-anchor-id={`file:${file.id}`}
                  className={highlightedId === `file:${file.id}` ? 'ring-2 ring-amber-400 bg-amber-50/40' : undefined}
                >
                  <td style={{ fontWeight: 500 }}>{file.name}</td>
                  <td>
                    {config.showPreviewColumn ? (
                      <ProgressiveImage src={file.file} alt={file.name} className="h-16 w-auto object-contain rounded border border-gray-200" hideOnError />
                    ) : (
                      <a href={file.file} target="_blank" rel="noreferrer" style={{ color: 'var(--color-navy)' }}>Download</a>
                    )}
                  </td>
                  <td>
                    <span className={`admin-badge ${file.is_active ? 'admin-badge--success' : 'admin-badge--error'}`}>
                      {file.is_active ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: '8px' }}>
                      <button onClick={() => onPreviewFile(file)} style={{ padding: '6px', backgroundColor: 'var(--color-blue-50)', color: 'var(--color-blue-700)', borderRadius: '4px' }} title="Preview File"><Search size={16} /></button>
                      <button onClick={() => onDeleteFile(file.id)} style={{ padding: '6px', backgroundColor: 'var(--color-red-50)', color: 'var(--color-red-700)', borderRadius: '4px' }} title="Delete File"><Trash2 size={16} /></button>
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
}
