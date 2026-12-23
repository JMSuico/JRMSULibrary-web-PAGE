import type { UploadJobRecord } from '@/src/Libs/uploadJobStore';

export interface BookUploadQueueBannerProps {
  activeJobs: UploadJobRecord[];
}

export function BookUploadQueueBanner({ activeJobs }: BookUploadQueueBannerProps) {
  if (activeJobs.length === 0) return null;

  return (
    <div className="mx-4 mt-4 px-4 py-2.5 rounded-lg bg-blue-50 border border-blue-200 text-blue-900 flex items-center justify-between gap-3 text-sm">
      <div className="flex items-center gap-2.5">
        <span className="w-4 h-4 border-2 border-blue-600 border-t-transparent rounded-full animate-spin shrink-0" />
        <span className="font-medium">
          Uploading {activeJobs.length} queued book{activeJobs.length > 1 ? 's' : ''} in background — safe to continue adding/editing or refresh.
        </span>
      </div>
      <span className="text-xs font-semibold text-blue-700 shrink-0">
        {activeJobs.filter((j) => j.status === 'uploading').length} active
      </span>
    </div>
  );
}
