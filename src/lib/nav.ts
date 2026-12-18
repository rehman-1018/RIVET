export type NavItem = {
  label: string;
  href: string;
  icon: string;
  status: 'live';
  description: string;
};

const ITEMS: Record<string, NavItem> = {
  dashboard: {
    label: 'Command Center',
    href: '/dashboard',
    icon: 'LayoutDashboard',
    status: 'live',
    description: '30-second overview of active issues, store health, and what needs action next.',
  },
  signals: {
    label: 'Emerging Signals',
    href: '/signals',
    icon: 'Radar',
    status: 'live',
    description: 'Discover repeated problems and unusual changes across stores early.',
  },
  incidents: {
    label: 'Incidents',
    href: '/incidents',
    icon: 'GitBranch',
    status: 'live',
    description: 'Browse, filter, and investigate grouped customer and staff reports.',
  },
  radar: {
    label: 'Store Health',
    href: '/radar',
    icon: 'Store',
    status: 'live',
    description: 'Monitor every store location, regional average, and hotspot baseline.',
  },
  resolve: {
    label: 'Tasks & Resolution',
    href: '/resolve',
    icon: 'ListChecks',
    status: 'live',
    description: 'Assign owners, track work in progress, and verify completion.',
  },
  notifications: {
    label: 'Notifications',
    href: '/notifications',
    icon: 'Bell',
    status: 'live',
    description: 'Review urgent P1 alerts, assignments, verification requests, and audit history.',
  },
  scout: {
    label: 'Scout',
    href: '/scout',
    icon: 'ScoutMascot',
    status: 'live',
    description: 'Ask plain-English questions about retail incidents and get evidence-backed answers.',
  },
  brief: {
    label: 'Intelligence Brief',
    href: '/brief',
    icon: 'FileText',
    status: 'live',
    description: 'Generate printable executive summaries and export incident reports.',
  },
  replay: {
    label: 'Time Lens',
    href: '/replay',
    icon: 'History',
    status: 'live',
    description: 'Step through historical incident timelines to see how issues emerged and resolved.',
  },
  ingestion: {
    label: 'Feedback Ingestion',
    href: '/ingestion',
    icon: 'Upload',
    status: 'live',
    description: 'Bring retail feedback and store data into RIVET so the system can spot patterns.',
  },
  model: {
    label: 'Model Insights',
    href: '/model',
    icon: 'BrainCircuit',
    status: 'live',
    description: 'Inspect classifier accuracy, anomaly screening, and test sample feedback.',
  },
  settings: {
    label: 'Settings',
    href: '/settings',
    icon: 'Settings',
    status: 'live',
    description: 'Manage your theme preference, product tour, account permissions, and system config.',
  },
};

/** Canonical order preserved for navigation invariants & tests. */
export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  { label: 'Overview', items: [ITEMS.dashboard] },
  { label: 'Monitor', items: [ITEMS.signals, ITEMS.incidents, ITEMS.radar] },
  { label: 'Take Action', items: [ITEMS.resolve, ITEMS.notifications] },
  { label: 'Intelligence', items: [ITEMS.scout, ITEMS.brief, ITEMS.replay] },
  { label: 'Data', items: [ITEMS.ingestion] },
  { label: 'Administration', items: [ITEMS.settings] },
];

/** Workflow-aligned sidebar hierarchy: Overview -> 1. Feedback -> 2. Issues -> 3. Actions -> 4. Insights -> Configuration. */
export const SIDEBAR_SECTIONS: { label: string; items: NavItem[] }[] = [
  { label: 'Overview', items: [ITEMS.dashboard] },
  { label: '1. Feedback', items: [ITEMS.ingestion] },
  { label: '2. Issues & Detection', items: [ITEMS.signals, ITEMS.incidents, ITEMS.scout, ITEMS.replay] },
  { label: '3. Actions', items: [ITEMS.resolve] },
  { label: '4. Insights', items: [ITEMS.brief, ITEMS.radar] },
  { label: 'Configuration', items: [ITEMS.settings] },
];

export const ALL_NAV: NavItem[] = NAV_GROUPS.flatMap((g) => g.items);
