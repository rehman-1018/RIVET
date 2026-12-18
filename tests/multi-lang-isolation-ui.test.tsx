// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { EN_CATALOG } from '@/lib/i18n/en';
import { HI_CATALOG } from '@/lib/i18n/hi';
import { KN_CATALOG } from '@/lib/i18n/kn';
import { TE_CATALOG } from '@/lib/i18n/te';
import { setClientLocale, getTranslations } from '@/lib/i18n';
import { validateRequestedScope, type CurrentUser } from '@/lib/permissions';
import { AccessDeniedPanel } from '@/components/AccessDeniedPanel';
import { StoreSelector } from '@/components/StoreSelector';
import { LoginForm } from '@/components/LoginForm';
import { LanguageToggle } from '@/components/LanguageToggle';
import { IndiaGeoMap } from '@/components/IndiaGeoMap';
import { DELHI_CAPITOL_POINT, projectIndia, resolveStoreGeo } from '@/lib/india-geo';
import {
  localizeIncidentTitle,
  localizePriorityReason,
  localizeRecommendedAction,
  localizeStatusHeadline,
  localizeStoreName,
} from '@/lib/i18n/localize-data';

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: any) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/login',
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock('@/app/actions', () => ({
  login: vi.fn(async () => undefined),
  registerAction: vi.fn(async () => ({ ok: false })),
}));

vi.mock('@/app/auth-actions', () => ({
  resendVerificationAction: vi.fn(async () => ({})),
}));

function flattenKeys(obj: unknown, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  if (Array.isArray(obj)) {
    obj.forEach((v, i) => Object.assign(out, flattenKeys(v, `${prefix}[${i}]`)));
    return out;
  }
  if (obj && typeof obj === 'object') {
    for (const [k, v] of Object.entries(obj)) {
      Object.assign(out, flattenKeys(v, prefix ? `${prefix}.${k}` : k));
    }
    return out;
  }
  out[prefix] = String(obj ?? '');
  return out;
}

describe('Complete multi-language i18n parity across en, hi, kn, te', () => {
  beforeEach(() => {
    setClientLocale('en');
  });

  it('has 100% matching non-empty leaf keys across EN, HI, KN, and TE catalogs', () => {
    const enFlat = flattenKeys(EN_CATALOG);
    const enKeys = Object.keys(enFlat).sort();
    for (const [name, cat] of [
      ['HI', HI_CATALOG],
      ['KN', KN_CATALOG],
      ['TE', TE_CATALOG],
    ] as const) {
      const flat = flattenKeys(cat);
      expect(Object.keys(flat).sort(), `${name} catalog key set`).toEqual(enKeys);
      for (const k of enKeys) {
        expect(flat[k]?.trim().length, `${name}.${k} must be non-empty`).toBeGreaterThan(0);
      }
    }
  });

  it('translates chrome/login headings cleanly across English, Hindi, Kannada, and Telugu via LanguageToggle & setClientLocale', () => {
    render(
      <div>
        <LanguageToggle initialLocale="en" />
        <LoginForm
          companies={[{ id: 'c1', name: 'Alpha Retail', company_code: 'ALPHA' }]}
          stores={[{ id: 's1', company_id: 'c1', store_code: 'ALP-01', store_name: 'Alpha Bengaluru', region: 'South', city: 'Bengaluru' }]}
          initialLocale="en"
        />
      </div>,
    );

    expect(screen.getByRole('button', { name: EN_CATALOG.auth.signInBtn })).toBeInTheDocument();

    act(() => setClientLocale('hi'));
    expect(screen.getByRole('button', { name: HI_CATALOG.auth.signInBtn })).toBeInTheDocument();

    act(() => setClientLocale('kn'));
    expect(screen.getByRole('button', { name: KN_CATALOG.auth.signInBtn })).toBeInTheDocument();

    act(() => setClientLocale('te'));
    expect(screen.getByRole('button', { name: TE_CATALOG.auth.signInBtn })).toBeInTheDocument();
  });

  it('returns distinct translated labels for India Geo Map legend and regions across locales', () => {
    expect(getTranslations('hi').geoMap.incidentStatus).toBe(HI_CATALOG.geoMap.incidentStatus);
    expect(getTranslations('kn').geoMap.incidentStatus).toBe(KN_CATALOG.geoMap.incidentStatus);
    expect(getTranslations('te').geoMap.incidentStatus).toBe(TE_CATALOG.geoMap.incidentStatus);
  });
});

describe('Role-tailored Registration UI & Searchable StoreSelector', () => {
  beforeEach(() => {
    setClientLocale('en');
  });

  it('displays Company Admin workspace creation fields vs mandatory StoreSelector for Manager & Worker', () => {
    render(
      <LoginForm
        companies={[{ id: 'c1', name: 'Alpha Retail', company_code: 'ALPHA' }]}
        stores={[{ id: 's1', company_id: 'c1', store_code: 'ALP-01', store_name: 'Alpha Bengaluru', region: 'South', city: 'Bengaluru' }]}
      />,
    );

    // Switch to Create Account tab
    fireEvent.click(screen.getByRole('tab', { name: EN_CATALOG.auth.createAccountTab }));

    // Select Company Admin role -> asks for Company Name, Company Code & Designation
    const roleSelect = screen.getByLabelText(/Requested role|Select your role/i);
    fireEvent.change(roleSelect, { target: { value: 'admin' } });
    expect(screen.getByLabelText(EN_CATALOG.auth.companyNameLabel)).toBeInTheDocument();
    expect(screen.getByLabelText(EN_CATALOG.auth.companyCodeLabel)).toBeInTheDocument();

    // Select Store Manager -> asks for company selection + mandatory searchable StoreSelector + designation
    fireEvent.change(roleSelect, { target: { value: 'manager' } });
    expect(screen.getByTestId('register-store-selector')).toBeInTheDocument();
    expect(screen.getByLabelText(/Designation \/ Job title/i)).toBeInTheDocument();
  });

  it('supports search filtering, empty state, and error/retry in StoreSelector', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        json: async () => ({ ok: false }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          stores: [
            { id: 's1', store_code: 'BLR-01', store_name: 'Indiranagar', region: 'South', city: 'Bengaluru' },
            { id: 's2', store_code: 'DEL-01', store_name: 'Connaught Place', region: 'North', city: 'New Delhi' },
          ],
        }),
      });
    vi.stubGlobal('fetch', fetchMock);

    render(<StoreSelector companyId="c1" required />);

    // First attempt failed -> Retry button appears
    await waitFor(() => expect(screen.getByRole('button', { name: /retry/i })).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    // Second attempt succeeds -> Search filters stores cleanly
    await waitFor(() => expect(screen.getByText(/Indiranagar/)).toBeInTheDocument());
    const search = screen.getByPlaceholderText(EN_CATALOG.auth.storeSelector.searchPlaceholder);
    fireEvent.change(search, { target: { value: 'Connaught' } });
    expect(screen.queryByText(/Indiranagar/)).not.toBeInTheDocument();
    expect(screen.getByText(/Connaught Place/)).toBeInTheDocument();

    // Non-matching search -> clear empty state
    fireEvent.change(search, { target: { value: 'NoSuchCityXYZ' } });
    expect(screen.getByText(EN_CATALOG.auth.storeSelector.noMatches)).toBeInTheDocument();
    vi.unstubAllGlobals();
  });
});

describe('URL parameter tampering guard & IndiaGeoMap rendering', () => {
  const authorizedStores = [
    { id: 's-b1', company_id: 'c-b', store_code: 'BET-01', store_name: 'Beta Mumbai', region: 'West', city: 'Mumbai' },
  ];

  const baseUser: CurrentUser = {
    id: 'u1',
    name: 'Beta Mgr',
    role: 'manager',
    account_status: 'approved',
    account_type: 'staff',
    email_verified: true,
    company_id: 'c-b',
    store_id: 's-b1',
    scope_region: 'West',
    designation: 'Store Manager',
    scope_review_required: false,
  };

  it('blocks Store Manager & Worker from tampering store=ALP-01 or region=North URL parameters', () => {
    expect(validateRequestedScope(baseUser, 'ALP-01', undefined, authorizedStores)).toMatchObject({
      ok: false,
      reason: 'store_locked',
    });
    expect(validateRequestedScope(baseUser, undefined, 'North', authorizedStores)).toMatchObject({
      ok: false,
      reason: 'region_locked',
    });
    expect(validateRequestedScope(baseUser, 'BET-01', 'West', authorizedStores)).toEqual({ ok: true });

    const adminUser: CurrentUser = { ...baseUser, role: 'admin', store_id: null, scope_region: null };
    expect(validateRequestedScope(adminUser, 'OTH-99', undefined, authorizedStores)).toMatchObject({
      ok: false,
      reason: 'outside_company',
    });

    render(<AccessDeniedPanel deniedTarget="ALP-01" reason="store_locked" />);
    expect(screen.getByTestId('access-denied-panel')).toBeInTheDocument();
  });

  it('renders geological IndiaGeoMap with J&K/Ladakh coordinates and timelineArcs in multiple locales', () => {
    const { container } = render(
      <IndiaGeoMap
        locale="hi"
        onSelectItem={() => {}}
        items={[
          { id: '1', store_code: 'SXR-01', store_name: 'Srinagar Store', region: 'North', tone: 'healthy', metricBadge: '90', headline: 'SXR-01', subline: '0 incidents' },
          { id: '2', store_code: 'BLR-02', store_name: 'Bengaluru Store', region: 'South', tone: 'critical', metricBadge: '42', headline: 'BLR-02', subline: '2 incidents' },
        ]}
        timelineArcs={[
          { id: 'arc-1', fromStoreCode: 'SXR-01', toStoreCode: 'BLR-02', tone: 'critical', active: true },
        ]}
      />,
    );
    expect(container.querySelector('svg')).not.toBeNull();
    expect(screen.getByText(HI_CATALOG.geoMap.incidentStatus)).toBeInTheDocument();
  });

  it('localizes dynamic store names, incident titles, priority reasons, and next actions cleanly while keeping numbers intact', () => {
    expect(KN_CATALOG.dashboard.charts.openVsResolved).not.toMatch(/\bvs\b/i);
    expect(TE_CATALOG.dashboard.charts.openVsResolved).not.toMatch(/\bvs\b/i);

    const storeKn = localizeStoreName('Bengaluru North', 'kn');
    expect(storeKn).toContain('ಬೆಂಗಳೂರು');
    expect(storeKn).not.toMatch(/Bengaluru|North/);

    const titleKn = localizeIncidentTitle('Billing / payment failures — Bengaluru North', 'kn');
    expect(titleKn).toContain('ಬೆಂಗಳೂರು');
    expect(titleKn).not.toMatch(/Billing|failures|Bengaluru|North/);

    const reasonKn = localizePriorityReason(
      'P1 — Urgent: high severity billing payment issue (45 reports on 4 channels) seen at 8 stores.',
      'kn',
    );
    expect(reasonKn).toContain('P1');
    expect(reasonKn).toContain('45');
    expect(reasonKn).toContain('4');
    expect(reasonKn).toContain('8');
    expect(reasonKn).not.toMatch(/high severity|reports on|seen at/);

    const nextHi = localizeRecommendedAction('Owner: acknowledge and start work', 'hi');
    expect(nextHi).not.toMatch(/Owner|acknowledge|start work/);

    const headlineTe = localizeStatusHeadline('te', 16, 4, 40);
    expect(headlineTe).toContain('16');
    expect(headlineTe).toContain('P1');
    expect(headlineTe).not.toMatch(/urgent|immediate action/);
  });

  it('places New Delhi accurately in Google Maps Web Mercator projection relative to Srinagar, Jaipur, and Mumbai', () => {
    const delhi = resolveStoreGeo({ store_code: 'DEL-01', store_name: 'Delhi Central', region: 'North' });
    const jaipur = resolveStoreGeo({ store_code: 'JAI-01', store_name: 'Jaipur Central', region: 'North' });
    const srinagar = resolveStoreGeo({ store_code: 'SGR-01', store_name: 'Srinagar Store', region: 'North' });
    const mumbai = resolveStoreGeo({ store_code: 'MUM-01', store_name: 'Mumbai West', region: 'West' });

    expect(delhi.x).toBe(DELHI_CAPITOL_POINT.x);
    expect(delhi.y).toBe(DELHI_CAPITOL_POINT.y);
    expect(srinagar.y).toBeLessThan(delhi.y);
    expect(delhi.y).toBeLessThan(jaipur.y);
    expect(jaipur.x).toBeLessThan(delhi.x);
    expect(mumbai.x).toBeLessThan(delhi.x);
    expect(projectIndia(37.1, 74.6).y).toBeLessThan(50);

    // Coastal stores resolve accurately onto inland neighborhood coordinates (never in the ocean)
    const velachery = resolveStoreGeo({ store_code: 'ST-DK8JZ', store_name: 'Saffron Market Velachery', region: 'South' });
    const adyar = resolveStoreGeo({ store_code: 'ST-FNN4E', store_name: 'Saffron Hyper Adyar', region: 'South' });
    const kochi = resolveStoreGeo({ store_code: 'ST-T4786', store_name: 'Saffron Market Edappally', region: 'South' });
    expect(velachery.lon).toBeLessThan(80.28);
    expect(adyar.lon).toBeLessThan(80.28);
    expect(velachery.lat).not.toBe(adyar.lat);
    expect(kochi.lon).toBeGreaterThan(76.25);

    // Smooth camera Zoom In / Zoom Out / Reset controls work cleanly
    render(
      <IndiaGeoMap
        locale="en"
        onSelectItem={() => {}}
        items={[
          { id: '1', store_code: 'CHN-01', store_name: 'Chennai Central', region: 'South', tone: 'critical', metricBadge: '40', headline: 'CHN-01', subline: '4 reports' },
        ]}
      />,
    );
    expect(screen.getByTestId('india-map-zoom-level')).toHaveTextContent('1.0×');
    fireEvent.click(screen.getByRole('button', { name: EN_CATALOG.geoMap.zoomIn }));
    expect(screen.getByTestId('india-map-zoom-level')).not.toHaveTextContent('1.0×');
    fireEvent.click(screen.getByRole('button', { name: EN_CATALOG.geoMap.zoomOut }));
    expect(screen.getByTestId('india-map-zoom-level')).toHaveTextContent('1.0×');
  });

  it('supports State selection enlargement and District store wide-spread drill-down with breadcrumbs', () => {
    render(
      <IndiaGeoMap
        locale="en"
        onSelectItem={() => {}}
        items={[
          { id: '1', store_code: 'CHN-01', store_name: 'Chennai Central', region: 'South', tone: 'critical', metricBadge: '40', headline: 'CHN-01', subline: '4 reports' },
          { id: '2', store_code: 'ST-DK8JZ', store_name: 'Saffron Market Velachery', region: 'South', tone: 'attention', metricBadge: '65', headline: 'Velachery', subline: '2 reports' },
          { id: '3', store_code: 'DEL-01', store_name: 'Delhi Central', region: 'North', tone: 'healthy', metricBadge: '92', headline: 'DEL-01', subline: '0 reports' },
        ]}
      />,
    );

    // Level 2: Click Tamil Nadu state polygon directly -> enlarges Tamil Nadu only & reveals district clusters
    fireEvent.click(screen.getByTestId('state-poly-TAMIL_NADU'));
    const breadcrumb = screen.getByTestId('india-geo-breadcrumb');
    expect(breadcrumb).toHaveTextContent('Tamil Nadu (2)');
    expect(screen.getByTestId('india-map-zoom-level')).not.toHaveTextContent('1.0×');

    // Level 3: Click Chennai district cluster -> widens district view (6.2×) and spreads stores into individual pins
    fireEvent.click(screen.getByTestId('india-map-cluster'));
    expect(screen.getByTestId('india-geo-breadcrumb')).toHaveTextContent('Chennai · District');
    expect(screen.getByTestId('india-map-zoom-level')).toHaveTextContent('6.2×');
    expect(screen.getAllByTestId('india-map-pin')).toHaveLength(2);
  });
});
