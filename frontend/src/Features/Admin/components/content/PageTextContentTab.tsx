import React from 'react';
import type { PageContent } from '@/src/Endpoints/cmsApi';
import { Edit2, RefreshCw, Save } from 'lucide-react';
import { BlockTextEditor } from '@/src/Components/Shared/BlockTextEditor';

export interface PageTextContentTabProps {
  contents: PageContent[];
  editedContents: Record<string, string>;
  editingContentId: string | null;
  isSavingContent: boolean;
  highlightedId: string | null;
  onEditContentChange: (slug: string, value: string) => void;
  onStartEdit: (slug: string) => void;
  onCancelEdit: (slug: string) => void;
  onSaveContent: (slug: string, content: string) => Promise<void>;
  onSeedDefaultTexts: () => void;
}

export function PageTextContentTab({
  contents,
  editedContents,
  editingContentId,
  isSavingContent,
  highlightedId,
  onEditContentChange,
  onStartEdit,
  onCancelEdit,
  onSaveContent,
  onSeedDefaultTexts,
}: PageTextContentTabProps) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
      <div className="flex justify-end">
        <button
          className="admin-btn admin-btn--primary flex items-center gap-2"
          style={{ background: 'var(--color-navy-mid)' }}
          onClick={onSeedDefaultTexts}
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
                onChange={(v) => onEditContentChange(item.slug, v)}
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
                  onClick={() => onCancelEdit(item.slug)}
                >
                  Cancel
                </button>
                <button
                  className="admin-btn admin-btn--primary flex items-center gap-2"
                  disabled={isSavingContent}
                  onClick={async () => {
                    const val = editedContents[item.slug] ?? item.content;
                    await onSaveContent(item.slug, val);
                  }}
                >
                  {isSavingContent ? <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin"></span> : <Save size={16} />} Save Changes
                </button>
              </div>
            ) : (
              <button
                className="admin-btn admin-btn--primary flex items-center gap-2"
                onClick={() => onStartEdit(item.slug)}
              >
                <Edit2 size={16} /> Edit
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
