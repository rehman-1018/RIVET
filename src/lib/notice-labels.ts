import { localizedNotice, type RivetLocale } from './i18n-core';

/** Plain module (not 'use client') so both server pages and client components can import the labels. */
export const NOTICE_LABEL: Record<string, string> = {
  critical_incident: 'Urgent incident',
  signal_detected: 'Emerging signal',
  task_assigned: 'Assigned to you',
  action_overdue: 'Task overdue',
  incident_escalated: 'Escalated',
  incident_resolved: 'Resolved',
  priority_escalated: 'Priority raised',
  evidence_submitted: 'Evidence submitted',
  verification_required: 'Verification needed',
  incident_reopened: 'Reopened',
  help_requested: 'Help requested',
  evidence_rejected: 'Evidence sent back',
  account_registration: 'Account approval required',
  account_approved: 'Account approved',
  account_rejected: 'Account rejected',
  role_changed: 'Account updated',
  workload_assigned: 'Workload assigned',
  workload_failed: 'Workload failure',
  ai_recommendation: 'AI recommendation',
  due_date_changed: 'Due date changed',
  manager_comment: 'Manager comment',
  recurrence_detected: 'Happening again',
  action_recommended: 'Suggested step',
  customer_message: 'Customer message',
};

export function getNoticeLabel(type: string, locale: RivetLocale = 'en'): string {
  if (locale === 'en' && type in NOTICE_LABEL) return NOTICE_LABEL[type];
  return localizedNotice(type, locale);
}
