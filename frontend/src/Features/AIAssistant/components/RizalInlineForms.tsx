import React from 'react';
import { ChevronDown } from 'lucide-react';
import { RESERVATION_ROOMS } from '@/src/Endpoints/settingsApi';

export type ChatFlowState =
  | 'suggestions'
  | 'email-form'
  | 'reservation-form'
  | 'rate-form'
  | 'credential-request-form';

const INPUT_CLASS =
  'w-full border border-gray-300 rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-500';

export interface RizalEmailFormProps {
  formName: string;
  onFormNameChange: (value: string) => void;
  formEmail: string;
  onFormEmailChange: (value: string) => void;
  formSubject: string;
  onFormSubjectChange: (value: string) => void;
  formMessage: string;
  onFormMessageChange: (value: string) => void;
  formFiles: File[];
  onFormFilesChange: React.Dispatch<React.SetStateAction<File[]>>;
  formError: string;
  onFormErrorChange: (value: string) => void;
  isSubmitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const RizalEmailForm: React.FC<RizalEmailFormProps> = ({
  formName,
  onFormNameChange,
  formEmail,
  onFormEmailChange,
  formSubject,
  onFormSubjectChange,
  formMessage,
  onFormMessageChange,
  formFiles,
  onFormFilesChange,
  formError,
  onFormErrorChange,
  isSubmitting,
  onSubmit,
  onCancel,
}) => (
  <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
    <form onSubmit={onSubmit} className="space-y-2">
      <input
        required
        type="text"
        placeholder="Name"
        maxLength={200}
        value={formName}
        onChange={(e) => onFormNameChange(e.target.value)}
        className={INPUT_CLASS}
      />
      <input
        required
        type="email"
        placeholder="Email"
        maxLength={254}
        value={formEmail}
        onChange={(e) => onFormEmailChange(e.target.value)}
        className={INPUT_CLASS}
      />
      <input
        required
        type="text"
        placeholder="Subject"
        maxLength={255}
        value={formSubject}
        onChange={(e) => onFormSubjectChange(e.target.value)}
        className={INPUT_CLASS}
      />
      <textarea
        required
        placeholder="Message"
        rows={3}
        maxLength={1000}
        value={formMessage}
        onChange={(e) => onFormMessageChange(e.target.value)}
        className={`${INPUT_CLASS} resize-none`}
      />

      <div className="flex flex-col gap-2">
        <label className="flex items-center gap-2 cursor-pointer text-sm text-gray-600 hover:text-blue-600 transition-colors">
          <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" fill="currentColor" viewBox="0 0 256 256">
            <path d="M213.66,82.34l-56-56A8,8,0,0,0,152,24H56A16,16,0,0,0,40,40V216a16,16,0,0,0,16,16H200a16,16,0,0,0,16-16V88A8,8,0,0,0,213.66,82.34ZM160,51.31,188.69,80H160ZM200,216H56V40h88V88a8,8,0,0,0,8,8h48V216ZM136,120v40H96a8,8,0,0,0,0,16h40v40a8,8,0,0,0,16,0V176h40a8,8,0,0,0,0-16H152V120a8,8,0,0,0-16,0Z"></path>
          </svg>
          <span>Attach Files (Max 10MB)</span>
          <input
            type="file"
            multiple
            className="hidden"
            accept=".png,.jpeg,.jpg,.gif,.docx,.xls,.xlsx,.pdf,.ppt,.pptx,.pub"
            onChange={(e: React.ChangeEvent<HTMLInputElement>) => {
              onFormErrorChange('');
              const files: File[] = Array.from(e.target.files || []);
              const allowedExts = ['png', 'jpeg', 'jpg', 'gif', 'docx', 'xls', 'xlsx', 'pdf', 'ppt', 'pptx', 'pub'];

              const errors: string[] = [];
              const validFiles = files.filter((f: File) => {
                const ext = f.name.includes('.') ? (f.name.split('.').pop() || '').toLowerCase() : '';
                if (!ext || !allowedExts.includes(ext)) {
                  errors.push(`Invalid type: ${f.name}`);
                  return false;
                }
                if (f.size > 10 * 1024 * 1024) {
                  errors.push(`File too large (>10MB): ${f.name}`);
                  return false;
                }
                return true;
              });

              // Check total size of all attached files
              const totalSize = [...formFiles, ...validFiles].reduce((acc, curr) => acc + curr.size, 0);
              if (totalSize > 10 * 1024 * 1024) {
                errors.push(`Total attachment size cannot exceed 10MB.`);
                // Don't add new files if they push us over the limit
                validFiles.length = 0;
              }

              if (errors.length > 0) {
                onFormErrorChange(errors.join(' | '));
              }

              if (validFiles.length > 0) {
                onFormFilesChange((prev) => [...prev, ...validFiles]);
              }

              // Reset input so same file can be selected again if removed
              e.target.value = '';
            }}
          />
        </label>
        {formError && (
          <div className="text-xs text-red-500 font-medium px-1 bg-red-50 p-2 rounded border border-red-100">
            {formError}
          </div>
        )}
        {formFiles.length > 0 && (
          <div className="flex flex-wrap gap-2 mt-1">
            {formFiles.map((f, i) => (
              <div
                key={i}
                className="flex items-center gap-1 bg-blue-50 text-blue-700 px-2 py-1 rounded-md text-xs border border-blue-100"
              >
                <span className="truncate max-w-[120px]">{f.name}</span>
                <button
                  type="button"
                  onClick={() => onFormFilesChange((prev) => prev.filter((_, idx) => idx !== i))}
                  className="text-blue-400 hover:text-blue-700 cursor-pointer p-0.5 rounded-full hover:bg-blue-100 transition-colors"
                >
                  <svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" fill="currentColor" viewBox="0 0 256 256">
                    <path d="M205.66,194.34a8,8,0,0,1-11.32,11.32L128,139.31,61.66,205.66a8,8,0,0,1-11.32-11.32L116.69,128,50.34,61.66A8,8,0,0,1,61.66,50.34L128,116.69l66.34-66.35a8,8,0,0,1,11.32,11.32L139.31,128Z"></path>
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
        >
          {isSubmitting ? 'Sending...' : 'Submit'}
        </button>
      </div>
    </form>
  </div>
);

export interface RizalReservationFormProps {
  formRoom: string;
  onFormRoomChange: (value: string) => void;
  roomAvailability: Record<string, boolean>;
  isRoomDropdownOpen: boolean;
  onRoomDropdownOpenChange: React.Dispatch<React.SetStateAction<boolean>>;
  formName: string;
  onFormNameChange: (value: string) => void;
  formEmail: string;
  onFormEmailChange: (value: string) => void;
  formSubject: string;
  onFormSubjectChange: (value: string) => void;
  formMessage: string;
  onFormMessageChange: (value: string) => void;
  formError: string;
  onFormErrorChange: (value: string) => void;
  isSubmitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const RizalReservationForm: React.FC<RizalReservationFormProps> = ({
  formRoom,
  onFormRoomChange,
  roomAvailability,
  isRoomDropdownOpen,
  onRoomDropdownOpenChange,
  formName,
  onFormNameChange,
  formEmail,
  onFormEmailChange,
  formSubject,
  onFormSubjectChange,
  formMessage,
  onFormMessageChange,
  formError,
  onFormErrorChange,
  isSubmitting,
  onSubmit,
  onCancel,
}) => {
  const allRoomsUnavailable = RESERVATION_ROOMS.every((room) => roomAvailability[room] === false);
  const isSelectedRoomValid = Boolean(formRoom && roomAvailability[formRoom] !== false);

  return (
    <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
      <form onSubmit={onSubmit} className="space-y-2">
        {/* Synced native select for form state consistency */}
        <select
          aria-hidden="true"
          tabIndex={-1}
          value={formRoom}
          onChange={(e) => {
            const val = e.target.value;
            if (!val || roomAvailability[val] !== false) {
              onFormRoomChange(val);
              onFormErrorChange('');
            }
          }}
          className="sr-only"
        >
          <option value="" disabled>
            Select Room/Table
          </option>
          {RESERVATION_ROOMS.map((room) => (
            <option key={room} value={room} disabled={roomAvailability[room] === false}>
              {room}
            </option>
          ))}
        </select>

        <div className="relative">
          <button
            type="button"
            aria-haspopup="listbox"
            aria-expanded={isRoomDropdownOpen}
            onClick={() => onRoomDropdownOpenChange((prev) => !prev)}
            className={`${INPUT_CLASS} bg-white flex items-center justify-between gap-2 text-left cursor-pointer ${
              formRoom ? 'text-gray-800' : 'text-gray-500'
            }`}
          >
            <span className="truncate">{formRoom || 'Select Room/Table'}</span>
            <ChevronDown
              size={16}
              className={`text-gray-400 shrink-0 transition-transform ${
                isRoomDropdownOpen ? 'rotate-180' : ''
              }`}
            />
          </button>

          {isRoomDropdownOpen && (
            <div
              role="listbox"
              aria-label="Room or Table Availability"
              className="mt-1.5 flex flex-col gap-1 p-1.5 rounded-lg border border-gray-200 bg-gray-50/80 shadow-inner"
            >
              {RESERVATION_ROOMS.map((room) => {
                const isAvailable = roomAvailability[room] !== false;
                const isSelected = formRoom === room;
                return (
                  <button
                    key={room}
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={!isAvailable}
                    aria-disabled={!isAvailable}
                    onClick={() => {
                      if (!isAvailable) return;
                      onFormRoomChange(room);
                      onFormErrorChange('');
                      onRoomDropdownOpenChange(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-md border text-xs font-medium text-left transition-colors ${
                      isAvailable
                        ? isSelected
                          ? 'text-blue-700 bg-blue-50 border-blue-400 cursor-pointer'
                          : 'text-gray-800 bg-white hover:bg-blue-50 border-gray-200 cursor-pointer'
                        : 'bg-gray-100 text-gray-400 border-gray-200 opacity-55 cursor-not-allowed pointer-events-none select-none'
                    }`}
                  >
                    <span className="truncate">{room}</span>
                    {!isAvailable && (
                      <span className="shrink-0 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-gray-200/80 text-gray-400">
                        Unavailable
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {allRoomsUnavailable && (
          <div className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-2.5 py-2 font-medium">
            All rooms and tables are currently unavailable for reservation. Please check back later.
          </div>
        )}

        {formError && (
          <div className="text-xs text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-2 font-medium">
            {formError}
          </div>
        )}

        <input
          required
          type="text"
          placeholder="Name"
          value={formName}
          onChange={(e) => onFormNameChange(e.target.value)}
          className={INPUT_CLASS}
        />
        <input
          required
          type="email"
          placeholder="Email"
          value={formEmail}
          onChange={(e) => onFormEmailChange(e.target.value)}
          className={INPUT_CLASS}
        />
        <input
          required
          type="text"
          placeholder="Subject"
          value={formSubject}
          onChange={(e) => onFormSubjectChange(e.target.value)}
          className={INPUT_CLASS}
        />
        <textarea
          required
          placeholder="Message"
          rows={3}
          value={formMessage}
          onChange={(e) => onFormMessageChange(e.target.value)}
          className={`${INPUT_CLASS} resize-none`}
        />
        <div className="flex gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={isSubmitting || allRoomsUnavailable || !isSelectedRoomValid}
            className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {isSubmitting ? 'Submitting...' : 'Submit'}
          </button>
        </div>
      </form>
    </div>
  );
};

export interface RizalRateFormProps {
  formRating: number;
  onFormRatingChange: (value: number) => void;
  formMessage: string;
  onFormMessageChange: (value: string) => void;
  isSubmitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const RizalRateForm: React.FC<RizalRateFormProps> = ({
  formRating,
  onFormRatingChange,
  formMessage,
  onFormMessageChange,
  isSubmitting,
  onSubmit,
  onCancel,
}) => (
  <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
    <form onSubmit={onSubmit} className="space-y-3">
      <div className="flex justify-center">
        <div className="chat-rating">
          {[5, 4, 3, 2, 1].map((star) => (
            <React.Fragment key={`chatstar-${star}`}>
              <input
                checked={formRating === star}
                onChange={() => onFormRatingChange(star)}
                name="chatRating"
                id={`chatstar${star}`}
                type="radio"
              />
              <label htmlFor={`chatstar${star}`} />
            </React.Fragment>
          ))}
        </div>
      </div>
      <textarea
        placeholder="Any comments? (optional)"
        rows={2}
        maxLength={1000}
        value={formMessage}
        onChange={(e) => onFormMessageChange(e.target.value)}
        className={`${INPUT_CLASS} resize-none`}
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
        >
          {isSubmitting ? 'Submitting...' : 'Submit Rating'}
        </button>
      </div>
    </form>
  </div>
);

export interface RizalCredentialRequestFormProps {
  formName: string;
  onFormNameChange: (value: string) => void;
  formEmail: string;
  onFormEmailChange: (value: string) => void;
  isSubmitting: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const RizalCredentialRequestForm: React.FC<RizalCredentialRequestFormProps> = ({
  formName,
  onFormNameChange,
  formEmail,
  onFormEmailChange,
  isSubmitting,
  onSubmit,
  onCancel,
}) => (
  <div className="bg-white rounded-xl border border-gray-200 p-3 shadow-sm">
    <form onSubmit={onSubmit} className="space-y-2">
      <input
        required
        type="text"
        placeholder="Your Name"
        value={formName}
        onChange={(e) => onFormNameChange(e.target.value)}
        className={INPUT_CLASS}
      />
      <input
        required
        type="email"
        placeholder="Your Email"
        value={formEmail}
        onChange={(e) => onFormEmailChange(e.target.value)}
        className={INPUT_CLASS}
      />
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 py-2 rounded-lg border border-gray-300 text-gray-600 text-sm font-medium hover:bg-gray-50 transition-colors cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSubmitting}
          className="flex-1 py-2 rounded-lg bg-blue-600 text-white text-sm font-medium hover:bg-blue-700 transition-colors cursor-pointer disabled:opacity-50"
        >
          {isSubmitting ? 'Sending...' : 'Request Credentials'}
        </button>
      </div>
    </form>
  </div>
);

export interface RizalInlineFormsProps {
  chatFlowState: ChatFlowState;
  formName: string;
  onFormNameChange: (value: string) => void;
  formEmail: string;
  onFormEmailChange: (value: string) => void;
  formSubject: string;
  onFormSubjectChange: (value: string) => void;
  formMessage: string;
  onFormMessageChange: (value: string) => void;
  formRoom: string;
  onFormRoomChange: (value: string) => void;
  formRating: number;
  onFormRatingChange: (value: number) => void;
  formFiles: File[];
  onFormFilesChange: React.Dispatch<React.SetStateAction<File[]>>;
  formError: string;
  onFormErrorChange: (value: string) => void;
  isSubmitting: boolean;
  roomAvailability: Record<string, boolean>;
  isRoomDropdownOpen: boolean;
  onRoomDropdownOpenChange: React.Dispatch<React.SetStateAction<boolean>>;
  onEmailSubmit: (e: React.FormEvent) => void;
  onReservationSubmit: (e: React.FormEvent) => void;
  onRateSubmit: (e: React.FormEvent) => void;
  onCredentialRequestSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const RizalInlineForms: React.FC<RizalInlineFormsProps> = ({
  chatFlowState,
  formName,
  onFormNameChange,
  formEmail,
  onFormEmailChange,
  formSubject,
  onFormSubjectChange,
  formMessage,
  onFormMessageChange,
  formRoom,
  onFormRoomChange,
  formRating,
  onFormRatingChange,
  formFiles,
  onFormFilesChange,
  formError,
  onFormErrorChange,
  isSubmitting,
  roomAvailability,
  isRoomDropdownOpen,
  onRoomDropdownOpenChange,
  onEmailSubmit,
  onReservationSubmit,
  onRateSubmit,
  onCredentialRequestSubmit,
  onCancel,
}) => {
  if (chatFlowState === 'email-form') {
    return (
      <RizalEmailForm
        formName={formName}
        onFormNameChange={onFormNameChange}
        formEmail={formEmail}
        onFormEmailChange={onFormEmailChange}
        formSubject={formSubject}
        onFormSubjectChange={onFormSubjectChange}
        formMessage={formMessage}
        onFormMessageChange={onFormMessageChange}
        formFiles={formFiles}
        onFormFilesChange={onFormFilesChange}
        formError={formError}
        onFormErrorChange={onFormErrorChange}
        isSubmitting={isSubmitting}
        onSubmit={onEmailSubmit}
        onCancel={onCancel}
      />
    );
  }

  if (chatFlowState === 'reservation-form') {
    return (
      <RizalReservationForm
        formRoom={formRoom}
        onFormRoomChange={onFormRoomChange}
        roomAvailability={roomAvailability}
        isRoomDropdownOpen={isRoomDropdownOpen}
        onRoomDropdownOpenChange={onRoomDropdownOpenChange}
        formName={formName}
        onFormNameChange={onFormNameChange}
        formEmail={formEmail}
        onFormEmailChange={onFormEmailChange}
        formSubject={formSubject}
        onFormSubjectChange={onFormSubjectChange}
        formMessage={formMessage}
        onFormMessageChange={onFormMessageChange}
        formError={formError}
        onFormErrorChange={onFormErrorChange}
        isSubmitting={isSubmitting}
        onSubmit={onReservationSubmit}
        onCancel={onCancel}
      />
    );
  }

  if (chatFlowState === 'rate-form') {
    return (
      <RizalRateForm
        formRating={formRating}
        onFormRatingChange={onFormRatingChange}
        formMessage={formMessage}
        onFormMessageChange={onFormMessageChange}
        isSubmitting={isSubmitting}
        onSubmit={onRateSubmit}
        onCancel={onCancel}
      />
    );
  }

  if (chatFlowState === 'credential-request-form') {
    return (
      <RizalCredentialRequestForm
        formName={formName}
        onFormNameChange={onFormNameChange}
        formEmail={formEmail}
        onFormEmailChange={onFormEmailChange}
        isSubmitting={isSubmitting}
        onSubmit={onCredentialRequestSubmit}
        onCancel={onCancel}
      />
    );
  }

  return null;
};
