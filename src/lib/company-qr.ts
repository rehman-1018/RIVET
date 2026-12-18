import type { SupabaseClient } from '@supabase/supabase-js';
import { isSchemaMissingError } from './users';

export interface CompanyIdentity {
  id: string;
  name: string;
  company_code: string;
  qr_token: string;
}

export interface CompanyStoreOption {
  id?: string;
  company_id?: string | null;
  store_code: string;
  store_name: string;
  city: string;
  region: string;
  qr_token?: string | null;
}

export interface ResolvedQrTarget {
  mode: 'company' | 'store';
  company: CompanyIdentity;
  stores: CompanyStoreOption[];
  preselectedStoreCode: string | null;
  schemaMissing?: boolean;
}

export function buildCompanyQrToken(companyCode?: string | null): string {
  const clean = String(companyCode || 'RIVET-CORE')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32);
  return `QR-${clean || 'RIVET-CORE'}`;
}

export async function loadUserCompanyIdentity(
  sb: SupabaseClient,
  companyId?: string | null,
): Promise<CompanyIdentity> {
  if (companyId) {
    const res = await sb
      .from('companies')
      .select('id,name,company_code')
      .eq('id', companyId)
      .maybeSingle();
    if (!res.error && res.data) {
      const c = res.data as { id: string; name: string; company_code: string };
      return {
        id: c.id,
        name: c.name,
        company_code: c.company_code,
        qr_token: buildCompanyQrToken(c.company_code),
      };
    }
  }
  return {
    id: companyId || '00000000-0000-4000-a000-000000000001',
    name: 'RIVET Retail Network',
    company_code: 'RIVET-CORE',
    qr_token: 'QR-RIVET-CORE',
  };
}

/**
 * Resolves either a Single Company QR Token (e.g. `QR-RIVET-CORE` or `QR-ACME`) or a store QR token/code.
 * Returns the company identity, all company branches for the branch selector, and optional preselected branch.
 */
export async function resolveQrTarget(
  admin: SupabaseClient,
  rawToken: string,
): Promise<ResolvedQrTarget | null> {
  const token = rawToken.trim();
  const upper = token.toUpperCase();
  const strippedCode = upper.startsWith('QR-') ? upper.slice(3) : upper;

  // 1. Check companies table by company_code (matches QR-RIVET-CORE, QR-<COMPANY_CODE>, etc.)
  const compRes = await admin
    .from('companies')
    .select('id,name,company_code')
    .eq('company_code', strippedCode)
    .maybeSingle();

  if (compRes.error && isSchemaMissingError(compRes.error)) {
    return {
      mode: 'company',
      company: {
        id: '00000000-0000-4000-a000-000000000001',
        name: 'RIVET Retail Network',
        company_code: 'RIVET-CORE',
        qr_token: 'QR-RIVET-CORE',
      },
      stores: [],
      preselectedStoreCode: null,
      schemaMissing: true,
    };
  }

  if (!compRes.error && compRes.data) {
    const comp = compRes.data as { id: string; name: string; company_code: string };
    const stRes = await admin
      .from('stores')
      .select('id,company_id,store_code,store_name,city,region,qr_token')
      .eq('company_id', comp.id)
      .order('store_code');
    const stores = ((stRes.data ?? []) as CompanyStoreOption[]);
    return {
      mode: 'company',
      company: {
        id: comp.id,
        name: comp.name,
        company_code: comp.company_code,
        qr_token: buildCompanyQrToken(comp.company_code),
      },
      stores,
      preselectedStoreCode: stores[0]?.store_code ?? null,
    };
  }

  // Fallback for legacy QR-RIVET-CORE before companies table exists or custom token
  if (upper === 'QR-RIVET-CORE' || upper === 'RIVET-CORE') {
    const stRes = await admin
      .from('stores')
      .select('id,store_code,store_name,city,region,qr_token')
      .order('store_code');
    if (stRes.error && isSchemaMissingError(stRes.error)) {
      return {
        mode: 'company',
        company: {
          id: '00000000-0000-4000-a000-000000000001',
          name: 'RIVET Retail Network',
          company_code: 'RIVET-CORE',
          qr_token: 'QR-RIVET-CORE',
        },
        stores: [],
        preselectedStoreCode: null,
        schemaMissing: true,
      };
    }
    const stores = (stRes.data ?? []) as CompanyStoreOption[];
    if (stores.length > 0) {
      return {
        mode: 'company',
        company: {
          id: '00000000-0000-4000-a000-000000000001',
          name: 'RIVET Retail Network',
          company_code: 'RIVET-CORE',
          qr_token: 'QR-RIVET-CORE',
        },
        stores,
        preselectedStoreCode: stores[0].store_code,
      };
    }
  }

  // 2. Legacy/per-store QR token or uppercase store_code fallback
  let storeRow: CompanyStoreOption | null = null;
  const byToken = await admin
    .from('stores')
    .select('id,company_id,store_code,store_name,city,region,qr_token')
    .eq('qr_token', token)
    .maybeSingle();

  if (byToken.error && isSchemaMissingError(byToken.error)) {
    return {
      mode: 'store',
      company: {
        id: '00000000-0000-4000-a000-000000000001',
        name: 'RIVET Retail Network',
        company_code: 'RIVET-CORE',
        qr_token: 'QR-RIVET-CORE',
      },
      stores: [],
      preselectedStoreCode: null,
      schemaMissing: true,
    };
  }
  if (byToken.data) {
    storeRow = byToken.data as CompanyStoreOption;
  } else {
    const byCode = await admin
      .from('stores')
      .select('id,company_id,store_code,store_name,city,region,qr_token')
      .eq('store_code', upper)
      .maybeSingle();
    if (byCode.error && isSchemaMissingError(byCode.error)) {
      return {
        mode: 'store',
        company: {
          id: '00000000-0000-4000-a000-000000000001',
          name: 'RIVET Retail Network',
          company_code: 'RIVET-CORE',
          qr_token: 'QR-RIVET-CORE',
        },
        stores: [],
        preselectedStoreCode: null,
        schemaMissing: true,
      };
    }
    storeRow = (byCode.data as CompanyStoreOption | null) ?? null;
  }

  if (!storeRow) return null;

  const company = await loadUserCompanyIdentity(admin, storeRow.company_id ?? null);
  let peerStores: CompanyStoreOption[] = [storeRow];
  if (storeRow.company_id) {
    const peersRes = await admin
      .from('stores')
      .select('id,company_id,store_code,store_name,city,region,qr_token')
      .eq('company_id', storeRow.company_id)
      .order('store_code');
    if (!peersRes.error && peersRes.data?.length) {
      peerStores = peersRes.data as CompanyStoreOption[];
    }
  }

  return {
    mode: 'store',
    company,
    stores: peerStores,
    preselectedStoreCode: storeRow.store_code,
  };
}
