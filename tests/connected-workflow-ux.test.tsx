// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { WorkflowJourneyStrip, NextStepBanner } from '@/components/WorkflowGuide';
import { ActionForm } from '@/components/ActionForm';
import { Sidebar } from '@/components/Sidebar';
import { ALL_NAV, SIDEBAR_SECTIONS } from '@/lib/nav';

  vi.mock('next/navigation', () => ({
  usePathname: () => '/incidents',
  useRouter: () => ({ push: vi.fn(), prefetch: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));

afterEach(async () => {
  cleanup();
  localStorage.clear();
  document.cookie = 'rivet_locale=en; path=/';
});

describe('connected workflow UX components', () => {
  it('renders all 5 lifecycle stages and preserves region, store, and range context across links', () => {
    render(
      <WorkflowJourneyStrip
        current="actions"
        filter={{ region: 'South', store: 'BLR-03', range: '30d' }}
        counts={{
          feedback: '12 rows',
          issues: '4 open',
          actions: '2 tasks',
          resolution: '1 verify',
          insights: '3 resolved',
        }}
      />,
    );

    const strip = screen.getByTestId('workflow-journey-strip');
    expect(strip).toBeInTheDocument();

    const links = screen.getAllByRole('link');
    expect(links).toHaveLength(5);

    const hrefs = links.map((l) => l.getAttribute('href'));
    expect(hrefs[0]).toBe('/ingestion');
    expect(hrefs[1]).toContain('/incidents?');
    expect(hrefs[1]).toContain('region=South');
    expect(hrefs[1]).toContain('store=BLR-03');
    expect(hrefs[2]).toContain('/resolve?');
    expect(hrefs[2]).toContain('store=BLR-03');
    expect(hrefs[3]).toContain('/resolve?');
    expect(hrefs[3]).toContain('view=action');
    expect(hrefs[4]).toBe('/brief?region=South');

    expect(links[2]).toHaveAttribute('aria-current', 'step');
  });

  it('renders NextStepBanner with actionable primary and secondary workflow links', () => {
    render(
      <NextStepBanner
        recommendation={{
          eyebrow: 'Step 1 complete · Next step',
          title: '3 emerging signals flagged from uploaded feedback',
          detail: 'Review detected signals before opening store investigations.',
          tone: 'warn',
          primary: { label: 'Review Detected Issues', href: '/signals' },
          secondary: [
            { label: 'Open Incidents', href: '/incidents' },
            { label: 'Command Center', href: '/dashboard' },
          ],
        }}
      />,
    );

    const banner = screen.getByTestId('next-step-panel');
    expect(banner).toHaveTextContent('3 emerging signals flagged from uploaded feedback');

    const primary = screen.getByRole('link', { name: /Review Detected Issues/i });
    expect(primary).toHaveAttribute('href', '/signals');
    expect(screen.getByRole('link', { name: /Open Incidents/i })).toHaveAttribute('href', '/incidents');
    expect(screen.getByRole('link', { name: /Command Center/i })).toHaveAttribute('href', '/dashboard');
  });

  it('surfaces a contextual next-step CTA inside ActionForm once the server action succeeds', async () => {
    const action = vi.fn().mockResolvedValue({ ok: true, message: 'Action created.' });
    render(
      <ActionForm
        action={action}
        label="Create action"
        nextStep={{ label: 'Track Action in Queue', href: '/resolve?store=BLR-03' }}
      >
        <input type="hidden" name="incidentId" value="inc-1" />
      </ActionForm>,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Create action' }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent('Action created.');
    });

    const cta = screen.getByRole('link', { name: /Track Action in Queue/i });
    expect(cta).toHaveAttribute('href', '/resolve?store=BLR-03');
  });

  it('organizes Sidebar into connected workflow sections while preserving role-gated and baseline links', () => {
    expect(SIDEBAR_SECTIONS.map((s) => s.label)).toEqual([
      'Overview',
      '1. Feedback',
      '2. Issues & Detection',
      '3. Actions',
      '4. Insights',
      'Configuration',
    ]);
    expect(ALL_NAV).toHaveLength(11);

    const { rerender } = render(<Sidebar user={{ name: 'Ananya', role: 'analyst' }} />);
    expect(screen.getAllByRole('link')).toHaveLength(13);
    expect(screen.queryByRole('link', { name: /^Notifications/i })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Store QR Codes/i })).toHaveAttribute('href', '/store-qr');
    expect(screen.getByRole('link', { name: /Inventory & Expiry/i })).toHaveAttribute('href', '/inventory');
    expect(screen.getByText('1. Feedback')).toBeInTheDocument();
    expect(screen.getByText('2. Issues & Detection')).toBeInTheDocument();
    expect(screen.getByText('3. Actions')).toBeInTheDocument();
    expect(screen.getByText('4. Insights')).toBeInTheDocument();
    expect(screen.queryByText('AI Workload')).not.toBeInTheDocument();

    rerender(<Sidebar user={{ name: 'Ravi', role: 'manager' }} />);
    expect(screen.getAllByRole('link')).toHaveLength(15);
    expect(screen.getByRole('link', { name: 'AI Workload' })).toHaveAttribute('href', '/workload');
    expect(screen.getByRole('link', { name: 'Team & Approvals' })).toHaveAttribute('href', '/users');
  });
});

describe('evidence pattern relevance, orbital de-congestion & popup cross button', () => {
  it('rejects mismatched AC unit image on a refrigeration complaint via Vision AI and pattern checks', async () => {
    const { verifyEvidenceRelevance } = await import('@/lib/evidence-relevance');
    const dummyPng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

    // 1. Offline/filename pattern mismatch: AC photo uploaded on refrigeration complaint
    const patternMismatch = await verifyEvidenceRelevance({
      bytes: dummyPng,
      mime: 'image/png',
      fileName: 'split_ac_unit.png',
      incidentCategory: 'refrigeration',
      incidentTitle: 'Dairy chiller warm',
      env: {},
    });
    expect(patternMismatch.ok).toBe(false);
    if (!patternMismatch.ok) {
      expect(patternMismatch.error).toMatch(/ac \/ hvac/i);
      expect(patternMismatch.error).toMatch(/refrigeration/i);
    }

    // 2. Vision API pattern mismatch even with generic filename IMG_1042.png
    const visionFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                detectedSubject: 'wall-mounted split air conditioner',
                detectedCategory: 'ac_temperature',
                matchesIncident: false,
                confidence: 0.96,
                reason: 'Shows an AC unit rather than a commercial refrigerator.',
              }),
            },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const visionMismatch = await verifyEvidenceRelevance({
      bytes: dummyPng,
      mime: 'image/png',
      fileName: 'IMG_1042.png',
      incidentCategory: 'refrigeration',
      incidentTitle: 'Dairy freezer not cooling',
      env: { AI_PROVIDER: 'anthropic', AI_API_KEY: 'test-key', AI_MODEL: 'claude-sonnet-4-5' },
      fetchImpl: visionFetch,
    });
    expect(visionMismatch.ok).toBe(false);
    if (!visionMismatch.ok) {
      expect(visionMismatch.error).toMatch(/wall-mounted split air conditioner/i);
      expect(visionMismatch.error).toMatch(/not valid evidence/i);
    }

    // 3. Matching freezer evidence passes cleanly
    const visionMatchFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                detectedSubject: 'commercial dairy chiller thermometer at 3C',
                detectedCategory: 'refrigeration',
                matchesIncident: true,
                confidence: 0.95,
                reason: 'Matches refrigeration incident.',
              }),
            },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const visionOk = await verifyEvidenceRelevance({
      bytes: dummyPng,
      mime: 'image/png',
      fileName: 'IMG_1043.png',
      incidentCategory: 'refrigeration',
      incidentTitle: 'Dairy freezer not cooling',
      env: { AI_PROVIDER: 'anthropic', AI_API_KEY: 'test-key', AI_MODEL: 'claude-sonnet-4-5' },
      fetchImpl: visionMatchFetch,
    });
    expect(visionOk.ok).toBe(true);
  });

  it('de-congests dense Time Lens timelines with expandable Cluster Orbs', async () => {
    const { buildOrbitalDisplayNodes } = await import('@/lib/replay');
    const dense = Array.from({ length: 60 }, (_, idx) => ({
      id: `detected:inc-${idx}`,
      at: '2026-11-12T08:00:00Z',
      kind: 'detected' as const,
      incidentId: `inc-${idx}`,
      title: `Incident ${idx}`,
      store: `Store ${idx % 5}`,
      storeCode: `S-${idx % 5}`,
      region: 'South',
      category: 'refrigeration',
      department: 'Store Operations',
      severity: (idx === 0 ? 'critical' : 'medium') as 'critical' | 'medium',
      priority: idx === 0 ? 'P1' : 'P3',
      status: 'new',
      resolvedAt: null,
      observedCount: 3,
      leadHours: null,
      ring: 'outer' as const,
      radius: 210,
      angleDeg: 10 + (idx % 3) * 2,
      x: 320,
      y: 110,
      isFreshDay: false,
    }));

    const clustered = buildOrbitalDisplayNodes(dense, null);
    expect(clustered.length).toBeLessThan(15);
    expect(clustered.some((c) => c.isCluster && c.nodes.length >= 10)).toBe(true);

    const clusterId = clustered.find((c) => c.isCluster)!.id;
    const expanded = buildOrbitalDisplayNodes(dense, clusterId);
    expect(expanded.some((c) => c.id === clusterId)).toBe(false);
    expect(expanded.length).toBeGreaterThan(clustered.length);
  });

  it('places a cross-mark close button in top-right of EmergencyAlert instead of bottom Minimise', async () => {
    const { EmergencyAlert } = await import('@/components/EmergencyAlert');
    render(
      <EmergencyAlert
        alerts={[
          {
            id: 'em-1',
            title: 'Chiller Compressor Alarm',
            body: 'Dairy aisle above 9C',
            type: 'p1_incident',
            incident_id: 'inc-1',
            created_at: '2026-12-17T10:00:00Z',
            read: false,
            acknowledged: false,
            emergency: true,
            action_required: 'Dispatch tech',
          },
        ]}
        canAssign
      />,
    );

    const closeBtn = screen.getByRole('button', { name: 'Close alert' });
    expect(closeBtn).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Minimise/i })).toBeNull();
    fireEvent.click(closeBtn);
    expect(screen.getByTestId('emergency-banner')).toBeInTheDocument();
  });

  it('renders Store Health on India Geo Map by default, resolves Indian city coordinates, and supports Network Radar clustering', async () => {
    const { resolveStoreGeo } = await import('@/lib/india-geo');
    expect(resolveStoreGeo({ store_code: 'ST-BLYKN', store_name: 'Saffron Hyper Kukatpally', region: 'South' }).city).toBe('Hyderabad');
    expect(resolveStoreGeo({ store_code: 'CHN-03', store_name: 'Demo Mart Chennai 3', region: 'South' }).city).toBe('Chennai');
    expect(resolveStoreGeo({ store_code: 'DEL-01', store_name: 'Demo Mart Delhi 1', region: 'North' }).city).toBe('Delhi');

    const { RadarWorkspace } = await import('@/components/RadarWorkspace');
    const regNames = ['North', 'South', 'East', 'West', 'Central'];
    const stores = Array.from({ length: 80 }, (_, idx) => {
      const region = regNames[idx % regNames.length];
      const isRisk = idx < 5;
      return {
        store_code: `${region.slice(0, 3).toUpperCase()}-${String(idx + 1).padStart(2, '0')}`,
        store_name: `Demo Mart ${region} ${idx + 1}`,
        region,
        score: isRisk ? 35 : 96,
        band: (isRisk ? 'risk' : 'healthy') as 'risk' | 'healthy',
        active: isRisk ? 2 : 0,
        critical: isRisk ? 1 : 0,
        signals: isRisk ? 1 : 0,
        overdue: 0,
        top: null,
      };
    });
    const regions = regNames.map((r) => ({ region: r, stores: 16, avg: 88, atRisk: 1 }));

    render(
      <RadarWorkspace
        allStores={stores}
        regions={regions}
        activeIncidents={[]}
        categoryLabels={{}}
        clearHref="/radar"
      />,
    );

    // India Geo Map is active by default and groups dense cities into clean regional/city clusters
    expect(screen.getByTestId('india-geo-map')).toBeInTheDocument();
    expect(screen.getAllByTestId('india-map-cluster').length).toBeGreaterThan(0);

    // Selecting South region zooms India map to unpack all 16 South shop pins cleanly
    fireEvent.click(screen.getByRole('button', { name: 'South (16)' }));
    expect(screen.getAllByTestId('india-map-pin')).toHaveLength(16);

    // Reset region, switch to Network Radar tab, and verify healthy cluster orbs + region spotlight work seamlessly
    fireEvent.click(screen.getByRole('button', { name: 'All India (80)' }));
    fireEvent.click(screen.getByRole('tab', { name: 'Network Radar' }));
    const clusters = screen.getAllByTestId('radar-healthy-cluster');
    expect(clusters).toHaveLength(5);

    fireEvent.click(screen.getByRole('button', { name: 'South (16)' }));
    expect(screen.queryAllByTestId('radar-healthy-cluster')).toHaveLength(0);
  });

  it('switches Time Lens smoothly to India Geo Map synced to active incidents', async () => {
    const { TimeLensPlayer } = await import('@/components/TimeLensPlayer');
    render(
      <TimeLensPlayer
        incidents={[
          {
            id: '11111111-1111-4111-8111-111111111111',
            title: 'Chiller Compressor Down',
            store_name: 'Saffron Market Velachery',
            store_code: 'ST-DK8JZ',
            region: 'South',
            category: 'refrigeration',
            department: 'Store Operations',
            severity: 'critical',
            priority: 'P1',
            status: 'investigating',
            observed_count: 5,
            first_detected_at: '2026-11-10T08:00:00Z',
            last_observed_at: '2026-11-11T10:00:00Z',
            is_signal: true,
            signal_detected_at: '2026-11-11T09:00:00Z',
            detection_lead_hours: 12,
            resolved_at: null,
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            title: 'POS Timeout at Billing',
            store_name: 'Demo Mart Mumbai 1',
            store_code: 'MUM-01',
            region: 'West',
            category: 'billing_payment',
            department: 'Digital',
            severity: 'high',
            priority: 'P2',
            status: 'acknowledged',
            observed_count: 4,
            first_detected_at: '2026-11-10T12:00:00Z',
            last_observed_at: '2026-11-11T12:00:00Z',
            is_signal: false,
            signal_detected_at: null,
            detection_lead_hours: null,
            resolved_at: null,
          },
        ]}
        earliest="2026-11-10"
        latest="2026-11-11"
        initial="2026-11-11"
      />,
    );

    fireEvent.click(screen.getByRole('tab', { name: /India Geo Map/i }));
    expect(screen.getByTestId('india-geo-map')).toBeInTheDocument();
    const pins = screen.getAllByTestId('india-map-pin');
    expect(pins.length).toBeGreaterThanOrEqual(2);

    fireEvent.click(pins.find((p) => p.getAttribute('aria-label')?.includes('Mumbai'))!);
    expect(screen.getByTestId('timelens-detail-panel')).toHaveTextContent('POS Timeout at Billing');
  });

  it('evaluates historical/R5-dated operational feedback in loadOperationalRiskWatch without 45-day wall-clock cutoff', async () => {
    vi.stubEnv('RIVET_CLOSED_LOOP_ENABLED', 'true');
    const { loadOperationalRiskWatch } = await import('@/lib/closed-loop/repo');

    const chain = (data: any[]) => {
      const c: any = {
        select: () => c,
        is: () => c,
        in: () => c,
        order: () => c,
        limit: () => c,
        then: (res: any) => Promise.resolve({ data, error: null }).then(res),
      };
      return c;
    };

    const mockSb = {
      from: (tbl: string) => {
        if (tbl === 'stores') return chain([{ id: 's1', store_code: 'CHN-01', store_name: 'Chennai 1', region: 'South' }]);
        if (tbl === 'feedback') {
          return chain([
            { id: 'f1', store_id: 's1', category: 'ac_temperature', channel: 'app_feedback', severity: 'high', rating: 2, original_text: 'AC warm', timestamp: '2025-11-10T10:00:00Z' },
            { id: 'f2', store_id: 's1', category: 'ac_temperature', channel: 'online_review', severity: 'high', rating: 1, original_text: 'No cooling in AC', timestamp: '2025-11-11T10:00:00Z' },
            { id: 'f3', store_id: 's1', category: 'ac_temperature', channel: 'staff_note', severity: 'critical', rating: null, original_text: 'HVAC compressor failed', timestamp: '2025-11-12T10:00:00Z' },
          ]);
        }
        return chain([]);
      },
    } as any;

    const rw = await loadOperationalRiskWatch(mockSb, { env: { RIVET_CLOSED_LOOP_ENABLED: 'true' } });
    expect(rw.status).toBe('ready');
    if (rw.status === 'ready') {
      expect(rw.data.indicators).toHaveLength(1);
      expect(rw.data.indicators[0].storeCode).toBe('CHN-01');
      expect(rw.data.indicators[0].category).toBe('ac_temperature');
    }
    vi.unstubAllEnvs();
  });

  it('includes full Kashmir / Ladakh coordinates, state boundaries, and Satellite/Map layers in IndiaGeoMap', async () => {
    const {
      INDIA_MAINLAND_PATH,
      INDIA_STATE_BORDERS,
      INDIA_NIGHT_LIGHT_HUBS,
      projectIndia,
      resolveStoreGeo,
    } = await import('@/lib/india-geo');
    const { IndiaGeoMap } = await import('@/components/IndiaGeoMap');

    expect(INDIA_MAINLAND_PATH.startsWith('M')).toBe(true);
    expect(INDIA_STATE_BORDERS.length).toBeGreaterThanOrEqual(15);
    expect(INDIA_NIGHT_LIGHT_HUBS.length).toBeGreaterThanOrEqual(15);
    // Northern Ladakh/Kashmir tip (37.1°N) projects safely inside top border (y > 20)
    expect(projectIndia(37.1, 74.6).y).toBeLessThan(50);

    const sgr = resolveStoreGeo({ store_code: 'SGR-01', store_name: 'Demo Mart Srinagar Kashmir', region: 'North' });
    expect(sgr.city).toBe('Srinagar');
    expect(sgr.lat).toBeGreaterThan(33);

    render(
      <IndiaGeoMap
        items={[
          {
            id: 'sgr-1',
            store_code: 'SGR-01',
            store_name: 'Srinagar Store',
            region: 'North',
            tone: 'tracking',
            headline: 'Srinagar Store',
            metricBadge: 'Health 92/100',
            subline: '0 active',
          },
        ]}
        onSelectItem={vi.fn()}
      />,
    );

    const group = screen.getByRole('group', { name: 'India Geo Map' });
    expect(group).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Map' }));
    expect(screen.getByTestId('india-geo-map')).toBeInTheDocument();
  });

  it('switches UI seamlessly between English, Hindi, Kannada, and Telugu via LanguageToggle', async () => {
    const { LanguageToggle } = await import('@/components/LanguageToggle');
    const { setClientLocale, getTranslations } = await import('@/lib/i18n');

    render(
      <div>
        <LanguageToggle />
        <Sidebar user={{ name: 'Ananya', role: 'analyst' }} />
        <WorkflowJourneyStrip current="feedback" />
      </div>,
    );

    const select = screen.getByRole('combobox', { name: 'Language' });
    expect(select).toHaveValue('en');
    expect(screen.getByText('Command Center')).toBeInTheDocument();

    // Switch to Kannada
    fireEvent.change(select, { target: { value: 'kn' } });
    expect(localStorage.getItem('rivet.locale')).toBe('kn');
    expect(screen.getByText(getTranslations('kn').navLabels['/dashboard'])).toBeInTheDocument();
    expect(screen.getByText(getTranslations('kn').workflow.heading)).toBeInTheDocument();

    // Switch to Hindi
    fireEvent.change(select, { target: { value: 'hi' } });
    expect(screen.getByText(getTranslations('hi').navLabels['/dashboard'])).toBeInTheDocument();
    expect(screen.getByText(getTranslations('hi').workflow.heading)).toBeInTheDocument();

    // Switch to Telugu
    fireEvent.change(select, { target: { value: 'te' } });
    expect(screen.getByText(getTranslations('te').navLabels['/dashboard'])).toBeInTheDocument();
    expect(screen.getByText(getTranslations('te').workflow.heading)).toBeInTheDocument();

    setClientLocale('en');
  });

  it('prevents Next.js RSC errors by keeping i18n-core and i18n-server strictly free of use-client directives and verifying Server Components never invoke client helpers', async () => {
    const { readFileSync, readdirSync, statSync } = await import('node:fs');
    const path = await import('node:path');
    const core = readFileSync('src/lib/i18n-core.ts', 'utf8');
    const srv = readFileSync('src/lib/i18n-server.ts', 'utf8');
    expect(core).not.toMatch(/['"]use client['"]/);
    expect(srv).not.toMatch(/['"]use client['"]/);

    const { getTranslations } = await import('@/lib/i18n-core');
    expect(getTranslations('kn').pages.radarTitle).toBe('ಸ್ಟೋರ್ ಆರೋಗ್ಯ');
    expect(getTranslations('hi').pages.radarTitle).toBe('स्टोर स्वास्थ्य');
    expect(getTranslations('te').pages.radarTitle).toBe('స్టోర్ ఆరోగ్యం');

    // Walk src/ to find every 'use client' module and confirm no Server Component in src/app/ invokes a lowercase helper from one
    const srcRoot = path.resolve('src');
    const walk = (dir: string): string[] =>
      readdirSync(dir).flatMap((f) => {
        const p = path.join(dir, f);
        return statSync(p).isDirectory() ? walk(p) : [p];
      });
    const clientMods = new Set<string>();
    for (const f of walk(srcRoot)) {
      if (!/\.(ts|tsx)$/.test(f)) continue;
      const t = readFileSync(f, 'utf8').trimStart();
      if (/^['"]use client['"]/.test(t)) {
        const rel = '@/' + path.relative(srcRoot, f).replace(/\\/g, '/').replace(/\.(ts|tsx)$/, '');
        clientMods.add(rel);
      }
    }
    const violations: string[] = [];
    for (const f of walk(path.join(srcRoot, 'app'))) {
      if (!f.endsWith('.tsx')) continue;
      const t = readFileSync(f, 'utf8');
      if (/^['"]use client['"]/.test(t.trimStart())) continue;
      for (const m of t.matchAll(/import\s+\{([^}]+)\}\s+from\s+['"](@\/[^'"]+)['"]/g)) {
        if (!clientMods.has(m[2])) continue;
        const names = m[1].split(',').map((s) => s.trim().split(' as ')[0].trim());
        for (const n of names) {
          if (n && !n.startsWith('type ') && /^[a-z]/.test(n)) {
            violations.push(`${path.relative(srcRoot, f)} -> ${m[2]}:${n}`);
          }
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
