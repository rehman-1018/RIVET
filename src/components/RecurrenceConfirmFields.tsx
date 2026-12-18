'use client';
import { useState } from 'react';
import { getTranslations, useRivetLocale } from '@/lib/i18n';

export function RecurrenceConfirmFields() {
  const [reopen, setReopen] = useState(false);
  const tr = getTranslations(useRivetLocale());

  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <label className="inline-flex items-center gap-1.5 text-[11.5px] text-ink">
          <input
            type="checkbox"
            name="reopenPrior"
            value="true"
            checked={reopen}
            onChange={(e) => setReopen(e.target.checked)}
            className="rounded border-line"
          />
          {tr.incidents.workflow.reopenIncident}
        </label>
        <input
          name="reason"
          required={reopen}
          minLength={reopen ? 5 : undefined}
          maxLength={1000}
          placeholder={reopen ? tr.incidents.workflow.reopenHint : tr.common.optional}
          aria-describedby={reopen ? 'recurrence-reopen-hint' : undefined}
          className="field !min-h-[30px] !py-1 !text-[12px]"
        />
      </div>
      <p id="recurrence-reopen-hint" className="text-[11px] text-slate">
        {reopen ? tr.incidents.workflow.reopenHint : tr.common.optional}
      </p>
    </div>
  );
}
