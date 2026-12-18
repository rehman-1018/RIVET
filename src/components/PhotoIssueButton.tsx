'use client';

import { useState } from 'react';
import dynamic from 'next/dynamic';
import { Camera } from 'lucide-react';

const LazyPhotoIssueModal = dynamic(
  () => import('./PhotoIssueModal').then((m) => m.PhotoIssueModal),
  { ssr: false },
);

export function PhotoIssueButton({
  stores = [],
  compactLabel = 'Report with Photo',
}: {
  stores?: { id: string; store_code: string; store_name: string }[];
  compactLabel?: string;
}) {
  const [loaded, setLoaded] = useState(false);

  if (loaded) {
    return <LazyPhotoIssueModal stores={stores} compactLabel={compactLabel} initialOpen />;
  }

  return (
    <button
      type="button"
      onClick={() => setLoaded(true)}
      className="btn-ghost !py-1.5 !text-[12.5px]"
    >
      <Camera className="h-3.5 w-3.5 text-cobalttext" aria-hidden />
      {compactLabel}
    </button>
  );
}
