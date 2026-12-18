/** Demo deployments set NEXT_PUBLIC_DEMO_MODE=true. The demo password is deliberately public: it only unlocks seeded demo accounts. */
export const isDemoMode = () => process.env.NEXT_PUBLIC_DEMO_MODE === 'true';
export const DEMO_ACCOUNTS = [
  { email: 'admin@rivet.demo', role: 'admin', note: 'Everything, including import and status changes. Best starting account for judges.' },
  { email: 'manager@rivet.demo', role: 'manager', note: 'Operate incidents, import data, manage actions.' },
  { email: 'analyst@rivet.demo', role: 'analyst', note: 'Operate incidents and import data.' },
  { email: 'viewer@rivet.demo', role: 'viewer', note: 'Read-only: shows that the server refuses changes.' },
  { email: 'ops@rivet.demo', role: 'store_ops', note: 'Store staff for Chennai: sees assigned tasks, uploads evidence.' },
  { email: 'ops2@rivet.demo', role: 'store_ops', note: 'Store staff for Bengaluru.' },
] as const;
export const demoPublicPassword = () => process.env.NEXT_PUBLIC_DEMO_PASSWORD ?? '';
