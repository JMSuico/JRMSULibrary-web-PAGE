import React from 'react';
import { createPortal } from 'react-dom';
import { Reply } from 'lucide-react';
import { DragDropFileUpload } from '@/src/Components/Shared/DragDropFileUpload';
import type { ContactMessage } from '@/src/Endpoints/contactApi';
import { AttachmentUploader } from './AttachmentUploader';

export interface ReplyAttachmentItem {
  uid: string;
  file: File;
  id?: string;
}

export interface ReplyModalState {
  message: ContactMessage;
  body: string;
  attachments: ReplyAttachmentItem[];
}

export interface EmailReplyModalProps {
  replyModal: ReplyModalState;
  isSendingReply: boolean;
  isDraftingAI: boolean;
  onClose: () => void;
  onAutoDraft: () => void;
  onChangeBody: (body: string) => void;
  onAddAttachments: (files: File[]) => void;
  onAttachmentComplete: (uid: string, fileId: string) => void;
  onRemoveAttachment: (uid: string) => void;
  onSend: () => void;
}

export const EmailReplyModal: React.FC<EmailReplyModalProps> = ({
  replyModal,
  isSendingReply,
  isDraftingAI,
  onClose,
  onAutoDraft,
  onChangeBody,
  onAddAttachments,
  onAttachmentComplete,
  onRemoveAttachment,
  onSend,
}) => {
  const isSendDisabled =
    !replyModal.body.trim() || replyModal.attachments.some((a) => !a.id);

  return createPortal(
    <div
      className="fixed backdrop-blur-sm inset-0 bg-black/60 flex items-center justify-center z-[9999] p-4 animate-modal-overlay"
      onClick={() => !isSendingReply && onClose()}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-lg overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="bg-gradient-to-r from-green-600 to-emerald-500 p-5 flex justify-between items-start">
          <div>
            <h2 className="text-xl font-bold text-white flex items-center gap-2">
              <Reply size={20} /> Reply to {replyModal.message.name}
            </h2>
            <p className="text-green-100 text-sm mt-1">Sending via katipunan.library@jrmsu.edu.ph</p>
          </div>
          {!isSendingReply && (
            <button onClick={onClose} className="text-green-100 hover:text-white" aria-label="Close">&times;</button>
          )}
        </div>
        <div className="p-5">
          <div className="mb-3 text-sm bg-gray-50 rounded-lg p-3 border border-gray-100">
            <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1">Original Message</p>
            <p className="font-medium text-gray-800">{replyModal.message.subject || 'No Subject'}</p>
            <p className="text-gray-600 text-xs mt-1 line-clamp-3">{replyModal.message.message}</p>
          </div>
          <div>
            <div className="flex items-center justify-between mb-2">
              <label className="block text-sm font-semibold text-gray-700">Your Reply</label>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={isDraftingAI}
                  onClick={onAutoDraft}
                  className="text-[10px] sm:text-xs px-2 py-1 bg-emerald-50 text-emerald-700 font-medium rounded hover:bg-emerald-100 border border-emerald-200 transition-colors flex items-center gap-1 disabled:opacity-50"
                  title="Auto-draft contextual reply with AI"
                >
                  {isDraftingAI ? (
                    <div className="w-3 h-3 border-2 border-emerald-600 border-t-transparent rounded-full animate-spin" />
                  ) : (
                    <span className="material-symbols-outlined text-[14px]">auto_awesome</span>
                  )}
                  Auto-Draft
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const vitalText = `Here are the institutional credentials for VitalSource Bookshelf:\n\nEmail: jrmsukclibrary@gmail.com\nPassword: Jrmsukclibrary@19\n\nPlease visit https://bookshelf.vitalsource.com/signin to login.`;
                    onChangeBody(replyModal.body ? replyModal.body + '\n\n' + vitalText : vitalText);
                  }}
                  className="text-[10px] sm:text-xs px-2 py-1 bg-blue-50 text-blue-700 font-medium rounded hover:bg-blue-100 border border-blue-200 transition-colors flex items-center gap-1"
                  title="Insert VitalSource Credentials"
                >
                  <span className="material-symbols-outlined text-[14px]">menu_book</span>
                  VitalSource
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const scholaarText = `Here are the institutional credentials for Scholaar:\n\nUsername: jrmsukc\nPassword: scholaar\n\nPlease visit http://scholaar.com/University/HomePage.aspx to login.`;
                    onChangeBody(replyModal.body ? replyModal.body + '\n\n' + scholaarText : scholaarText);
                  }}
                  className="text-[10px] sm:text-xs px-2 py-1 bg-amber-50 text-amber-700 font-medium rounded hover:bg-amber-100 border border-amber-200 transition-colors flex items-center gap-1"
                  title="Insert Scholaar Credentials"
                >
                  <span className="material-symbols-outlined text-[14px]">school</span>
                  Scholaar
                </button>
              </div>
            </div>
            <textarea
              rows={6}
              disabled={isSendingReply}
              className="w-full border border-gray-200 rounded-lg px-3 py-2.5 text-sm resize-none focus:ring-2 focus:ring-green-500 focus:border-transparent outline-none disabled:opacity-60"
              placeholder="Type your reply here..."
              maxLength={1000}
              value={replyModal.body}
              onChange={(e) => onChangeBody(e.target.value)}
            />
          </div>

          <div>
            <label className="block text-sm font-semibold text-gray-700 mb-2 mt-3">Attachments (Max 10MB each)</label>
            <DragDropFileUpload
              accept="*/*"
              multiple={true}
              maxSizeMB={10}
              onFilesSelected={onAddAttachments}
              label="Click to attach files or drag and drop"
              subLabel="Maximum file size: 10MB each"
            />
            <div className="mt-2 max-h-[150px] overflow-y-auto pr-1">
              {replyModal.attachments.map((att) => (
                <AttachmentUploader
                  key={att.uid}
                  file={att.file}
                  onComplete={(id) => onAttachmentComplete(att.uid, id)}
                  onError={(err) => {
                    console.error(`Upload failed for ${att.file.name}: ${err}`);
                  }}
                  onRemove={() => onRemoveAttachment(att.uid)}
                />
              ))}
            </div>
          </div>
        </div>
        <div className="p-4 border-t border-gray-100 flex justify-end gap-3">
          <button
            onClick={onClose}
            className="admin-btn admin-btn--secondary"
          >
            Cancel
          </button>
          <button
            disabled={isSendDisabled}
            className={`admin-btn admin-btn--primary flex items-center gap-2 ${isSendDisabled ? 'opacity-50 cursor-not-allowed bg-gray-400 border-gray-400' : ''}`}
            onClick={onSend}
          >
            <Reply size={16} /> Send Reply
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
};
